"""Explicit, revision-bound reinterpretation of retained PayPal evidence."""
import hashlib
import re

from money import categorization, paypal
from money.currency_storage import TABLES as CURRENCY_TABLES
from money.planning import Conflict, Planning, canonical, read_snapshot


MATCHING_POLICY = 'paypal-currency-match-v1'
_BASELINE_TABLES = (
    'accounts', 'imports', 'import_coverage', 'transactions', 'classification_decisions',
    'paypal_groups', 'paypal_group_evidence', 'paypal_events', 'paypal_funding_matches',
    'paypal_group_problems', 'reimbursement_allocations', 'reimbursement_sets',
    'recurring_obligations', 'recurring_charges', 'confirmed_category_rules',
    'confirmed_merchant_aliases', 'merchant_scope_rules', 'exact_description_mappings',
    'user_merchants', 'confirmed_transaction_type_rules', 'transfer_pairs',
) + CURRENCY_TABLES


def migrate(db):
    columns = {row[1] for row in db.execute('PRAGMA table_info(paypal_groups)')}
    if 'interpretation_version' not in columns:
        db.execute("""ALTER TABLE paypal_groups ADD COLUMN interpretation_version
            TEXT NOT NULL DEFAULT 'paypal-csv-v1'""")
    if 'problem_kind' not in columns:
        db.execute("""ALTER TABLE paypal_groups ADD COLUMN problem_kind
            TEXT NOT NULL DEFAULT 'unclassified'""")


def _group_ids(values):
    if (not isinstance(values, list) or not 1 <= len(values) <= 100
            or any(not isinstance(value, str) or not re.fullmatch('[a-f0-9]{64}', value)
                   for value in values)
            or len(set(values)) != len(values)):
        raise ValueError('Select 1 to 100 distinct PayPal group IDs.')
    return sorted(values)


class PayPalReprocessing:
    def __init__(self, ledger, workspace_id):
        self.ledger = ledger
        self.db = ledger.db
        self.workspace_id = workspace_id

    def _baseline(self, group_ids):
        digest = hashlib.sha256()
        digest.update(canonical([self.workspace_id, group_ids, paypal.INTERPRETATION_VERSION,
                                 categorization.versions(), MATCHING_POLICY]).encode())
        for table in _BASELINE_TABLES:
            digest.update(table.encode())
            for row in self.db.execute(f'SELECT * FROM {table} ORDER BY rowid'):
                digest.update(canonical(list(row)).encode())
        return digest.hexdigest()

    @staticmethod
    def _targets(ledger, group_ids):
        rows = []
        for identifier in group_ids:
            row = ledger.db.execute('''SELECT g.*,a.name,a.account_type FROM paypal_groups g
                JOIN accounts a ON a.id=g.account_id WHERE g.id=?''', (identifier,)).fetchone()
            if not row or row['account_type'] != 'paypal':
                raise ValueError('A selected PayPal group is unavailable.')
            rows.append(dict(row))
        return rows

    @staticmethod
    def _protected(ledger):
        manual = {}
        for row in ledger.db.execute('''SELECT t.* FROM transactions t
                JOIN classification_decisions d ON d.transaction_id=t.id WHERE d.manual_override=1'''):
            manual[row['id']] = {key: row[key] for key in row.keys() if key != 'review_version'}
        linked_ids = {row[0] for row in ledger.db.execute('''
            SELECT incoming_transaction_id FROM reimbursement_allocations
            UNION SELECT expense_transaction_id FROM reimbursement_allocations
            UNION SELECT transaction_id FROM recurring_charges''')}
        linked = {row['id']: row for row in ledger.transactions() if row['id'] in linked_ids}
        return manual, linked

    def _run(self, ledger, group_ids, operation_id=None):
        targets = self._targets(ledger, group_ids)
        protected = self._protected(ledger)
        before_transactions = ledger.db.execute('SELECT count(*) FROM transactions').fetchone()[0]
        processed = 0
        for group in targets:
            if group['interpretation_version'] == paypal.INTERPRETATION_VERSION:
                continue
            destination = {'id': group['account_id'], 'name': group['name'], 'account_type': 'paypal'}
            ledger._reprocess_paypal_group(group['id'], destination)
            processed += 1
        if processed:
            ledger._reconcile_paypal_funding()
        from money.currency_matching import run_automatic
        matches = run_automatic(ledger.db, operation_id=operation_id, group_ids=set(group_ids))
        if self._protected(ledger) != protected:
            raise Conflict('Reprocessing would change a protected manual or linked financial decision.')
        current = self._targets(ledger, group_ids)
        remaining = sum(row['status'] == 'unresolved' or ledger.db.execute(
            'SELECT 1 FROM paypal_group_problems WHERE group_id=?', (row['id'],)).fetchone() is not None
            for row in current)
        resolved = sum(old['status'] == 'unresolved' and new['status'] == 'resolved'
                       and ledger.db.execute('SELECT 1 FROM paypal_group_problems WHERE group_id=?',
                                              (new['id'],)).fetchone() is None
                       for old, new in zip(targets, current))
        return {'workspace_id': self.workspace_id, 'group_ids': group_ids,
                'interpretation_version': paypal.INTERPRETATION_VERSION,
                'processed': processed, 'unchanged': len(targets) - processed,
                'currency_matches': [{'group_id': item['purchase']['group_id'],
                                      'event_key': item['purchase']['event_key'],
                                      'source_id': item['charge']['source_id'],
                                      'transaction_id': item['charge']['transaction_id']}
                                     for item in matches],
                'resolved': resolved, 'remaining': remaining,
                'created_transactions': ledger.db.execute('SELECT count(*) FROM transactions').fetchone()[0] - before_transactions}

    def preview(self, group_ids):
        from money.ledger import Ledger
        identifiers = _group_ids(group_ids)
        with read_snapshot(self.db):
            self._targets(self.ledger, identifiers)
            baseline = self._baseline(identifiers)
            scratch = Ledger(':memory:')
            try:
                self.db.backup(scratch.db)
                with scratch.db:
                    scratch.db.execute('BEGIN IMMEDIATE')
                    result = self._run(scratch, identifiers)
            finally:
                scratch.db.close()
        return dict(result, preview_token=baseline)

    def apply(self, *, group_ids, interpretation_version, preview_token, operation_id, confirm):
        identifiers = _group_ids(group_ids)
        if confirm is not True:
            raise ValueError('Explicit reprocessing confirmation is required.')
        if not isinstance(preview_token, str) or not re.fullmatch('[a-f0-9]{64}', preview_token):
            raise ValueError('Provide a valid reprocessing preview token.')
        if not isinstance(interpretation_version, str) or not 1 <= len(interpretation_version) <= 100:
            raise ValueError('Provide an interpretation policy version.')
        payload = {'group_ids': list(group_ids), 'interpretation_version': interpretation_version,
                   'preview_token': preview_token, 'operation_id': operation_id, 'confirm': confirm}

        def save():
            if interpretation_version != paypal.INTERPRETATION_VERSION:
                raise Conflict('PayPal interpretation policy changed. Preview the current policy.')
            if self._baseline(identifiers) != preview_token:
                raise Conflict('Reprocessing baseline changed. Reload evidence and preview again.')
            return self._run(self.ledger, identifiers, operation_id)
        return Planning(self.ledger).mutate('paypal_reprocess', payload, save)
