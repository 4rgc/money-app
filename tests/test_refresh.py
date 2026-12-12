import json
import tempfile
import unittest
from pathlib import Path

from money import answer_journal, refresh
from money.ledger import Ledger
import test_currency_candidates
import test_paypal_reconciliation
Base = test_paypal_reconciliation.PayPalReconciliationTests
del test_paypal_reconciliation


def reject(db, subject, other, operation):
    with db:
        db.execute("INSERT OR IGNORE INTO planning_receipts(operation_id,kind,payload_hash,result)"
                   " VALUES(?,'answer','h','{}')", (operation,))
        db.execute('INSERT INTO answer_journal(kind,subject,value,operation_id) VALUES(?,?,?,?)',
                   ('reject_match', subject, json.dumps({'other': other}), operation))


class TransferRefreshTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.ledger = Ledger(Path(self.temp.name) / 'fictional-refresh.sqlite')
        self.addCleanup(self.ledger.db.close)

    def add(self, account, amount, date='2026-02-01'):
        preview = self.ledger.preview(
            f'Date,Description,Amount\n{date},Fictional move,{amount / 100:.2f}\n', account, {})
        self.ledger.commit(preview['token'], [0])
        row = self.ledger.db.execute('SELECT max(id) FROM transactions').fetchone()[0]
        self.ledger.update(row, {'kind': 'transfer', 'category': 'Other',
                                 'irregular': False, 'group_name': ''})
        return row

    def pairs(self):
        return [tuple(r) for r in self.ledger.db.execute(
            'SELECT debit_transaction_id,credit_transaction_id FROM transfer_pairs ORDER BY id')]

    def wipe(self):
        with self.ledger.db:
            self.ledger.db.execute('DELETE FROM transfer_pairs')

    def wipe_and_compare(self, first, second):
        a = self.add(*first, date='2026-03-01')
        b = self.add(*second, date='2026-03-02')
        built = self.pairs()
        self.assertEqual(len(built), 1)
        self.assertEqual({a, b}, set(built[0]))
        self.wipe()
        refresh.refresh(self.ledger.db)
        self.assertEqual(self.pairs(), built)

    def test_wipe_and_refresh_rebuilds_the_same_pair_debit_first(self):
        self.wipe_and_compare(('Chequing', -900), ('Savings', 900))

    def test_wipe_and_refresh_rebuilds_the_same_pair_credit_first(self):
        self.wipe_and_compare(('Savings', 900), ('Chequing', -900))

    def test_rejected_pair_is_never_remade_by_a_later_import(self):
        a = self.add('Chequing', -900)
        b = self.add('Savings', 900)
        self.assertEqual(len(self.pairs()), 1)
        reject(self.ledger.db, f'transaction:{a}', f'transaction:{b}', 'op-1')
        self.wipe()
        refresh.refresh(self.ledger.db)
        self.assertEqual(self.pairs(), [])
        self.add('Credit', 100, date='2026-02-02')
        self.assertEqual(self.pairs(), [])

    def test_rejected_candidate_does_not_block_a_unique_alternative(self):
        a = self.add('Chequing', -900)
        b = self.add('Savings', 900)
        reject(self.ledger.db, f'transaction:{a}', f'transaction:{b}', 'op-1')
        self.wipe()
        c = self.add('Credit', 900, date='2026-02-02')
        self.assertEqual(self.pairs(), [(a, c)])

    def test_a_rejection_without_a_partner_is_ignored(self):
        self.add('Chequing', -900)
        with self.ledger.db:
            self.ledger.db.execute("INSERT INTO planning_receipts(operation_id,kind,payload_hash,result)"
                                   " VALUES('op-9','answer','h','{}')")
            self.ledger.db.execute("INSERT INTO answer_journal(kind,subject,value,operation_id)"
                                   " VALUES('reject_match','transaction:1','{}','op-9')")
        self.assertEqual(answer_journal.rejected_pairs(self.ledger.db), set())

    def test_undoing_the_rejection_lets_the_pair_return(self):
        a = self.add('Chequing', -900)
        b = self.add('Savings', 900)
        reject(self.ledger.db, f'transaction:{a}', f'transaction:{b}', 'op-1')
        self.wipe()
        refresh.refresh(self.ledger.db)
        rejection = self.ledger.db.execute('SELECT id FROM answer_journal').fetchone()[0]
        with self.ledger.db:
            self.ledger.db.execute("INSERT INTO planning_receipts(operation_id,kind,payload_hash,result)"
                                   " VALUES('op-2','answer','h','{}')")
            self.ledger.db.execute('''INSERT INTO answer_journal(kind,subject,value,operation_id,undoes_id)
                VALUES('undo',?,'{}','op-2',?)''', (f'transaction:{a}', rejection))
        self.assertEqual(answer_journal.rejected_pairs(self.ledger.db), set())
        refresh.refresh(self.ledger.db)
        self.assertEqual(self.pairs(), [(a, b)])


class FundingRefreshTests(unittest.TestCase):
    setUp = Base.setUp
    bank = Base.bank
    purchase = Base.purchase
    categorized = Base.categorized

    MATCHES = 'SELECT event_group_id,event_key,transaction_id FROM paypal_funding_matches'

    def typed_bank(self):
        bank = self.categorized()
        self.ledger.update(bank, {'kind': 'paypal_transfer', 'category': 'Shopping',
                                 'irregular': False, 'group_name': ''})
        return bank

    def test_rejected_funding_pair_is_not_remade_and_a_later_import_keeps_it_apart(self):
        bank = self.typed_bank()
        group = self.purchase()
        self.assertEqual([r[2] for r in self.ledger.db.execute(self.MATCHES)], [bank])
        reject(self.ledger.db, f'paypal_group:{group}', f'transaction:{bank}', 'op-1')
        refresh.refresh(self.ledger.db)
        self.assertEqual(self.ledger.db.execute(self.MATCHES).fetchall(), [])
        self.purchase(date='11/26/2026', time='09:00:00')
        self.assertNotIn((group, bank), [(r[0], r[2]) for r in self.ledger.db.execute(self.MATCHES)])

    def wipe_and_compare(self):
        built = [tuple(r) for r in self.ledger.db.execute(self.MATCHES)]
        self.assertTrue(built)
        with self.ledger.db:
            self.ledger.db.execute('DELETE FROM paypal_funding_matches')
        refresh.refresh(self.ledger.db)
        self.assertEqual(built, [tuple(r) for r in self.ledger.db.execute(self.MATCHES)])

    def test_wipe_and_refresh_rebuilds_funding_bank_first(self):
        self.typed_bank()
        self.purchase()
        self.wipe_and_compare()

    def test_wipe_and_refresh_rebuilds_funding_purchase_first(self):
        self.purchase()
        self.typed_bank()
        self.wipe_and_compare()


class CurrencyRefreshTests(unittest.TestCase):
    setUp = test_currency_candidates.CurrencyCandidateTests.setUp
    purchase = test_currency_candidates.CurrencyCandidateTests.purchase
    cad = test_currency_candidates.CurrencyCandidateTests.cad

    def matches(self):
        return self.db.execute('SELECT purchase_group_id FROM paypal_currency_matches').fetchall()

    def test_rejected_currency_pair_is_not_matched_and_returns_when_undone(self):
        key = self.purchase()
        charge = self.cad('2017-01-04', 1360)
        reject(self.db, f'paypal_group:{key[0]}', f'transaction:{charge}', 'op-1')
        refresh.refresh(self.db)
        self.assertEqual(self.matches(), [])
        rejection = self.db.execute('SELECT id FROM answer_journal').fetchone()[0]
        with self.db:
            self.db.execute("INSERT INTO planning_receipts(operation_id,kind,payload_hash,result)"
                            " VALUES('op-2','answer','h','{}')")
            self.db.execute("INSERT INTO answer_journal(kind,subject,value,operation_id,undoes_id)"
                            " VALUES('undo',?,'{}','op-2',?)", (f'paypal_group:{key[0]}', rejection))
        with self.db:
            self.db.execute('BEGIN IMMEDIATE') if not self.db.in_transaction else None
            refresh.refresh(self.db)
        self.assertEqual(len(self.matches()), 1)


del Base


if __name__ == '__main__':
    unittest.main()
