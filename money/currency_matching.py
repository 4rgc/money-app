"""Atomic automatic and reviewed matching of PayPal purchases to outgoing bank charges."""
import hashlib
import re

from money.currency_candidates import POLICY as CANDIDATE_POLICY
from money.currency_candidates import _Calculation, _compute, _versions, evaluate
from money.exchange_rates import ExchangeRates
from money.paypal_reprocessing import PayPalReprocessing
from money.planning import Conflict, Planning, canonical, integer, read_snapshot

POLICY = 'paypal-currency-match-v1'
KIND = 'paypal_currency_match'
_KEY = '[a-f0-9]{64}'
_LINKED = {'linked_allocation': 'a reimbursement allocation', 'linked_recurrence': 'a recurring obligation',
           'linked_transfer': 'a Transfer pair', 'transfer_intent': 'Transfer intent'}


def _identity(source_id, transaction_id):
    return (source_id, transaction_id)


def _find(items, identity):
    return next((item for item in items
                 if _identity(item['charge']['source_id'], item['charge']['transaction_id']) == identity), None)


def _match(db, group_id, event_key, identity, authority, include_protected, operation_id, rates=None):
    """Write one match from the current candidate calculation. Raises Conflict when anything disagrees."""
    calculation = _Calculation(db, rates)
    found = calculation.purchases(group_id, event_key)
    if not found:
        raise ValueError('PayPal purchase was not found.')
    purchase = found[0]
    if purchase['state'] != 'open':
        raise Conflict('This PayPal purchase is no longer open for account matching.')
    versions = _versions(db)
    items, incompatible, outcome, snapshot = _compute(calculation, versions, purchase)
    item = _find(items, identity)
    if item is None:
        raise Conflict('The selected outgoing bank charge is not a current compatible candidate.')
    if authority == 'automatic' and not (
            outcome['status'] == 'automatic' and item['auto_eligible']
            and _identity(outcome['automatic_charge']['source_id'],
                          outcome['automatic_charge']['transaction_id']) == identity):
        raise Conflict('Automatic matching limits are no longer satisfied.')
    expected = item['expected']
    if expected['status'] != 'available' or not item['compatible'] or not expected['expected_amount_minor']:
        raise Conflict('The selected charge has no usable expected amount.')
    charge = item['charge']
    protections = item['protections']
    linked = [code for code in protections if code != 'manual_decision']
    if linked:
        raise Conflict('The outgoing bank charge is tied to ' + _LINKED[linked[0]]
                       + '. Resolve it separately before matching.')
    if protections and not include_protected:
        raise Conflict('The outgoing bank charge has a protected manual decision. Explicitly include it.')
    if authority == 'automatic' and protections:
        raise Conflict('Protected charges are never matched automatically.')
    native = db.execute('''SELECT * FROM paypal_native_events WHERE group_id=? AND event_key=?''',
                        (group_id, event_key)).fetchone()
    if native['cad_transaction_id'] is not None and charge['currency'] == 'CAD' \
            and native['cad_amount_cents'] != charge['amount_minor']:
        merchant = db.execute('''SELECT coalesce(d.manual_override,0) manual FROM transactions t
            LEFT JOIN classification_decisions d ON d.transaction_id=t.id WHERE t.id=?''',
            (native['cad_transaction_id'],)).fetchone()
        if merchant and (merchant['manual'] or db.execute('''SELECT 1 FROM reimbursement_allocations
                WHERE incoming_transaction_id=?1 OR expense_transaction_id=?1
                UNION SELECT 1 FROM recurring_charges WHERE transaction_id=?1
                UNION SELECT 1 FROM transfer_pairs WHERE debit_transaction_id=?1 OR credit_transaction_id=?1''',
                (native['cad_transaction_id'],)).fetchone()):
            raise Conflict('The protected or linked merchant decision conflicts with the actual CAD charge. '
                           'Resolve it separately.')
    from money.paypal_native_review import check_allocated_history, establish_cad_value
    if native['cad_amount_cents'] is None and charge['currency'] == 'CAD':
        check_allocated_history(db, native)
    created_source = charge['source_id'] is None
    source_id = charge['source_id']
    if created_source:
        row = db.execute('SELECT import_id,source_row,account_id,date FROM transactions WHERE id=?',
                         (charge['transaction_id'],)).fetchone()
        source_id = db.execute('''INSERT INTO currency_sources
            (account_id,import_id,source_row,currency,precision,amount_minor,source_date,transaction_id)
            VALUES(?,?,?,'CAD',2,?,?,?)''', (row['account_id'], row['import_id'], row['source_row'],
                                          charge['amount_minor'], row['date'], charge['transaction_id'])).lastrowid
    rate_ids = expected['rate_observation_ids']
    distance, difference = item['time_distance'], item['value_difference_minor']
    evidence = {'policy': POLICY, 'candidate_policy': CANDIDATE_POLICY, 'snapshot_id': snapshot,
                'versions': versions, 'authority': authority, 'expected': expected,
                'actual': {'source_id': source_id, 'transaction_id': charge['transaction_id'],
                           'currency': charge['currency'], 'amount_minor': charge['amount_minor'],
                           'date': charge['source_date']},
                'time_distance': distance, 'value_difference_minor': difference,
                'qualifies': item['qualifies'], 'reasons': item['reasons'],
                'protected_consent': bool(protections), 'pool_total': len(items),
                'qualifying_count': outcome['qualifying_count'], 'incompatible_count': incompatible,
                'native_cad_before_cents': native['cad_amount_cents']}
    db.execute('''INSERT INTO paypal_currency_matches
        (purchase_group_id,purchase_event_key,incoming_event_key,outgoing_source_id,rule_id,rule_revision,
         rate_observation_id,expected_amount_minor,expected_currency,authority,policy_version,
         evidence_json,operation_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)''',
        (group_id, event_key, purchase['incoming_funds']['event_key'], source_id,
         expected['rule_id'], expected['rule_revision'], rate_ids[0] if rate_ids else None,
         -abs(expected['expected_amount_minor']), expected['expected_currency'], authority, POLICY,
         canonical(evidence), operation_id))
    cad_after = native['cad_amount_cents']
    if charge['transaction_id'] is not None:
        db.execute('''UPDATE transactions SET paypal_transfer_intent=1,type_rule_id=NULL,
            type_rule_revision=0,type_rule_baseline_kind='',review_version=review_version+1
            WHERE id=?''', (charge['transaction_id'],))
    purchase_transaction = native['cad_transaction_id']
    if cad_after is None and charge['currency'] == 'CAD':
        cad_after = charge['amount_minor']
        purchase_transaction = establish_cad_value(db, group_id, event_key, cad_after)
    return {'policy': POLICY, 'authority': authority, 'snapshot_id': snapshot,
            'purchase': {'group_id': group_id, 'event_key': event_key, 'currency': purchase['currency'],
                         'amount_minor': purchase['amount_minor'], 'date': purchase['date'],
                         'account_name': purchase['account_name'],
                         'incoming_event_key': purchase['incoming_funds']['event_key']},
            'charge': {'source_id': source_id, 'transaction_id': charge['transaction_id'],
                       'account_id': charge['account_id'], 'account_name': item['account_name'],
                       'currency': charge['currency'], 'amount_minor': charge['amount_minor'],
                       'date': charge['source_date'], 'description': charge['description']},
            'expected': expected, 'value_difference_minor': difference, 'time_distance': distance,
            'created_source': created_source, 'protected_consent': bool(protections),
            'pool': {'total': len(items), 'qualifying_count': outcome['qualifying_count']},
            'actual_cad_cost': {'before_cents': native['cad_amount_cents'], 'after_cents': cad_after,
                                'cad_value_needed': cad_after is None},
            'purchase_transaction_id': purchase_transaction,
            'conditions_cleared': ['matching_needed'] + (
                ['cad_value_unavailable'] if native['cad_amount_cents'] is None and cad_after is not None else []),
            'conditions_remaining': ['cad_value_unavailable'] if cad_after is None else [],
            'excluded_funding': charge['transaction_id'] is not None}


def run_automatic(db, *, operation_id=None, group_ids=None, rates=None):
    """Match every purchase whose current outcome is automatic. Per-purchase failures leave it for review."""
    if not db.execute("SELECT 1 FROM paypal_native_events WHERE kind='purchase' LIMIT 1").fetchone():
        return []
    rates = rates or ExchangeRates(db)
    from money.answer_journal import rejected_pairs
    rejected = rejected_pairs(db)
    matched = []
    for entry in evaluate(db, rates=rates)['purchases']:
        purchase = entry['purchase']
        if (entry['outcome']['status'] != 'automatic'
                or (group_ids is not None and purchase['group_id'] not in group_ids)):
            continue
        charge = entry['outcome']['automatic_charge']
        if charge['transaction_id'] is not None and frozenset((
                f"paypal_group:{purchase['group_id']}",
                f"transaction:{charge['transaction_id']}")) in rejected:
            continue
        db.execute('SAVEPOINT currency_automatic')
        try:
            matched.append(_match(db, purchase['group_id'], purchase['event_key'],
                                  _identity(charge['source_id'], charge['transaction_id']),
                                  'automatic', False, operation_id, rates))
        except Conflict:
            db.execute('ROLLBACK TO currency_automatic')
        db.execute('RELEASE currency_automatic')
    return matched


class CurrencyMatching:
    def __init__(self, ledger, workspace_id):
        self.ledger = ledger
        self.db = ledger.db
        self.workspace_id = workspace_id

    def _baseline(self):
        base = PayPalReprocessing(self.ledger, self.workspace_id)._baseline([])
        proposals = [list(row) for row in self.db.execute(
            'SELECT * FROM categorization_proposals ORDER BY rowid')]
        return hashlib.sha256(canonical([POLICY, base, proposals]).encode()).hexdigest()

    @staticmethod
    def _validate(group_id, event_key, source_id, transaction_id, include_protected):
        for value in (group_id, event_key):
            if not isinstance(value, str) or not re.fullmatch(_KEY, value):
                raise ValueError('Provide a PayPal purchase group ID and event key.')
        for value, name in ((source_id, 'Source ID'), (transaction_id, 'Transaction ID')):
            if value is not None:
                integer(value, name, 1)
        if source_id is None and transaction_id is None:
            raise ValueError('Select an outgoing bank charge by source or transaction ID.')
        if type(include_protected) is not bool:
            raise ValueError('Protected decision consent must be explicit.')

    def _token(self, group_id, event_key, source_id, transaction_id, include_protected):
        snapshot = _compute_snapshot(self.db, group_id, event_key)
        return hashlib.sha256(canonical([self._baseline(), snapshot, group_id, event_key, source_id,
                                         transaction_id, include_protected]).encode()).hexdigest()

    def preview(self, *, group_id, event_key, source_id, transaction_id, include_protected):
        from money.ledger import Ledger
        self._validate(group_id, event_key, source_id, transaction_id, include_protected)
        with read_snapshot(self.db):
            token = self._token(group_id, event_key, source_id, transaction_id, include_protected)
            scratch = Ledger(':memory:')
            try:
                self.db.backup(scratch.db)
                with scratch.db:
                    scratch.db.execute('BEGIN IMMEDIATE')
                    result = _match(scratch.db, group_id, event_key, _identity(source_id, transaction_id),
                                    'manual', include_protected, None)
            finally:
                scratch.db.close()
        return dict(result, workspace_id=self.workspace_id, preview_token=token,
                    include_protected=include_protected)

    def apply(self, *, group_id, event_key, source_id, transaction_id, include_protected,
              preview_token, operation_id, confirm):
        self._validate(group_id, event_key, source_id, transaction_id, include_protected)
        if confirm is not True or not isinstance(preview_token, str) or not re.fullmatch(_KEY, preview_token):
            raise ValueError('Provide explicit confirmation and a valid preview token.')
        payload = dict(group_id=group_id, event_key=event_key, source_id=source_id,
                       transaction_id=transaction_id, include_protected=include_protected,
                       preview_token=preview_token, operation_id=operation_id, confirm=confirm)

        def save():
            if self._token(group_id, event_key, source_id, transaction_id, include_protected) != preview_token:
                raise Conflict('Matching baseline changed. Reload candidates and preview again.')
            return dict(_match(self.db, group_id, event_key, _identity(source_id, transaction_id),
                               'manual', include_protected, operation_id),
                        workspace_id=self.workspace_id, include_protected=include_protected)
        return Planning(self.ledger).mutate(KIND, payload, save)

    def operation(self, identifier):
        found = Planning(self.ledger).operation(identifier)
        if found['receipt'] and found['receipt']['kind'] != KIND:
            raise Conflict('Operation ID belongs to a different request.')
        return dict(found, workspace_id=self.workspace_id)


def _compute_snapshot(db, group_id, event_key):
    calculation = _Calculation(db)
    found = calculation.purchases(group_id, event_key)
    if not found:
        raise ValueError('PayPal purchase was not found.')
    return _compute(calculation, _versions(db), found[0])[3]
