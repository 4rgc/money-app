import tempfile
import unittest
from pathlib import Path

import test_currency_candidates as base
from money.backup import snapshot_database
from money.conversion_rules import save_rule
from money.currency_storage import legacy_cad_exclusions
from money.ledger import Ledger
from money.reporting import Reporting
from test_conversion_rules import rule, seed_rates

WORKSPACE = 'fictional-integration-workspace'
TABLES = ('transactions', 'imports', 'classification_decisions', 'planning_receipts',
          'reimbursement_sets', 'reimbursement_allocations', 'paypal_funding_matches')


class CurrencyIntegrationTests(unittest.TestCase):
    purchase = base.CurrencyCandidateTests.purchase

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'fictional-integration.sqlite'
        self.open_ledger(self.path)

    def open_ledger(self, path):
        import itertools
        self.ledger = Ledger(path)
        self.addCleanup(self.ledger.db.close)
        self.ledger.automatic_currency_matching = True
        self.db = self.ledger.db
        self.serial = itertools.count(1)
        self.paypal = self.ledger.create_account('Fictional PayPal', 'a' * 32, 'paypal')['account']['id']
        self.amex = self.ledger.create_account('Fictional Amex', 'b' * 32)['account']['id']
        self.bank = self.ledger.create_account('Fictional Chequing', 'c' * 32)['account']['id']
        self.savings = self.ledger.create_account('Fictional Savings', 'd' * 32)['account']['id']
        seed_rates(self.db, '1.36')
        save_rule(self.ledger, **rule(self.amex, '1' * 32, fee_percent='0'))

    def add(self, day, cents, account, text):
        preview = self.ledger.preview(f'Date,Description,Amount\n{day},{text},{cents / 100:.2f}\n',
                                      account_id=account, mapping=base.MAPPING)
        self.ledger.commit(preview['token'], [0])
        return self.db.execute('SELECT max(id) FROM transactions').fetchone()[0]

    def cad(self, day, cents):
        number = next(self.serial)
        self.add(day, -cents, self.amex, f'Fictional card charge {number}')
        return self.db.execute('SELECT id FROM transactions WHERE description=?',
                               (f'Fictional card charge {number}',)).fetchone()[0]

    def seed_existing_work(self):
        out = self.add('2017-01-10', -2350, self.bank, 'Fictional move out')
        into = self.add('2017-01-10', 2350, self.savings, 'Fictional move in')
        for row in (out, into):
            self.ledger.update(row, {'kind': 'transfer', 'category': 'Other', 'irregular': False, 'group_name': ''})
        grocery = self.add('2017-01-06', -4200, self.bank, 'Fictional grocer')
        self.ledger.update(grocery, {'kind': 'expense', 'category': 'Groceries', 'irregular': False, 'group_name': ''})
        refund = self.add('2017-01-08', 1000, self.bank, 'Fictional friend repays')
        with self.db:
            self.db.execute("INSERT INTO reimbursement_sets VALUES(?,1,'expense')", (refund,))
            self.db.execute('INSERT INTO reimbursement_allocations VALUES(?,?,1000)', (refund, grocery))
        return [out, into, grocery, refund]

    def preserved(self, ids):
        marks = ','.join('?' * len(ids))
        state = {'transactions': [tuple(r) for r in self.db.execute(
            f'SELECT * FROM transactions WHERE id IN ({marks}) ORDER BY id', ids)]}
        for table in ('reimbursement_sets', 'reimbursement_allocations'):
            state[table] = [tuple(r) for r in self.db.execute(f'SELECT * FROM {table} ORDER BY rowid')]
        return state

    def reports(self, ledger=None):
        service = Reporting(ledger or self.ledger, WORKSPACE)
        return [service.dashboard('2017-01', include_irregular=True, basis=basis)
                for basis in ('actual', 'prorated')]

    def matches(self):
        return self.db.execute('SELECT * FROM paypal_currency_matches').fetchall()

    def test_matching_in_either_order_leaves_other_workflows_unchanged_and_survives_restore(self):
        for order in ('paypal_first', 'charge_first'):
            with self.subTest(order=order):
                self.path.unlink(missing_ok=True)
                self.open_ledger(self.path)
                ids = self.seed_existing_work()
                before, report_before = self.preserved(ids), self.reports()
                if order == 'paypal_first':
                    key = self.purchase()
                    charge = self.cad('2017-01-04', 1360)
                else:
                    charge = self.cad('2017-01-04', 1360)
                    key = self.purchase()
                self.assertEqual(len(self.matches()), 1)
                self.assertEqual(self.matches()[0]['purchase_group_id'], key[0])
                self.assertIn(charge, legacy_cad_exclusions(self.db))
                self.assertEqual(self.preserved(ids), before)
                after = self.reports()
                for basis_before, basis_after in zip(report_before, after):
                    self.assertEqual(basis_after['total_cents'], basis_before['total_cents'] + 1360)
                self.assertEqual(self.db.execute(
                    "SELECT cad_amount_cents,cad_authority FROM paypal_native_events WHERE kind='purchase'"
                ).fetchone()[:], (-1360, 'matched_charge'))
                backup = Path(self.temp.name) / f'{order}-backup.sqlite'
                snapshot_database(self.db, backup)
                restored = Ledger(backup)
                try:
                    self.assertEqual(self.reports(restored), after)
                    self.assertEqual(len(restored.db.execute('SELECT * FROM paypal_currency_matches').fetchall()), 1)
                    self.assertEqual(restored.db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
                    self.assertEqual(restored.db.execute('PRAGMA foreign_key_check').fetchall(), [])
                    for table in TABLES:
                        self.assertEqual(
                            [tuple(r) for r in restored.db.execute(f'SELECT * FROM {table} ORDER BY rowid')],
                            [tuple(r) for r in self.db.execute(f'SELECT * FROM {table} ORDER BY rowid')])
                finally:
                    restored.db.close()


if __name__ == '__main__':
    unittest.main()
