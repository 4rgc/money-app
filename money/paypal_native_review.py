"""Category review and CAD valuation hand-off for recognized native PayPal purchases."""
import json
import re

from money import merchant_matching, merchant_rules
from money.planning import Conflict, Planning, canonical, has_planning, integer, read_snapshot

KIND = 'paypal_native_category'
_KEY = '[a-f0-9]{64}'
_STATES = ('all', 'review', 'cad_unavailable', 'matching_needed')


def merchant_name(db, identity):
    if identity.get('source') == 'user' and identity.get('id', '').isdecimal():
        row = db.execute('SELECT canonical_name FROM user_merchants WHERE id=?',
                         (int(identity['id']),)).fetchone()
        return row['canonical_name'] if row else ''
    return ''


def resolve_category(db, description, account_name, source, amount_cents):
    """Confirmed merchant/category rule outcome for one PayPal merchant event."""
    outcome = merchant_rules.resolve(db, description, account=account_name, institution='PayPal')
    category = outcome.get('category') if outcome and outcome.get('status') == 'confirmed' else None
    context = merchant_matching.ledger_context(source)
    rule = None
    if not (outcome and outcome.get('status') == 'review'):
        rule = merchant_matching.confirmed_category_for(
            db, description=description, location=context['location'], account=account_name,
            institution='PayPal', country=context['country'],
            direction='outflow' if amount_cents < 0 else 'inflow', source_type=context['source_type'])
        if rule and (category is None or category == rule['category']):
            category = rule['category']
        elif rule:
            rule = None
    provenance = ({'source': 'confirmed_category_rule', 'rule_id': rule['id'],
                   'revision': rule['revision'], 'matching_version': rule['matching_version'],
                   'match_scope': rule['match_scope'], 'match_method': rule['_match_method']}
                  if rule else {'source': 'confirmed_user_rule'} if category else {})
    return category, outcome, provenance


def source_cells(db, import_id, source_row):
    from money.paypal import HEADERS
    from money.tabular import read_statement
    row = db.execute('SELECT source FROM imports WHERE id=?', (import_id,)).fetchone()
    try:
        headers, records = read_statement(row['source'].removeprefix('﻿'), set(HEADERS))
        values = next(values for line, values in records if line == source_row)
        return dict(zip(headers, values))
    except (ValueError, StopIteration, TypeError):
        return {}


def insert_merchant_transaction(db, import_id, account, date, description, amount, source_row,
                                cells, source_rows):
    """One PayPal merchant expense with its classification decision. Used by import and by CAD valuation."""
    db.execute('''INSERT INTO transactions
        (import_id,source_row,account,date,description,amount_cents,kind,category,account_id)
        VALUES(?,?,?,?,?,?,'expense','Uncategorized',?)''',
        (import_id, source_row, account['name'], date, description, amount, account['id']))
    transaction_id = db.execute('SELECT last_insert_rowid()').fetchone()[0]
    category, outcome, provenance = resolve_category(db, description, account['name'], cells, amount)
    if category:
        db.execute('UPDATE transactions SET category=? WHERE id=?', (category, transaction_id))
    from money.categorization import CATEGORY_SET_VERSION
    from money.normalization import NORMALIZATION_VERSION
    identity = outcome.get('merchant') or {} if outcome else {}
    db.execute('''INSERT INTO classification_decisions
        (transaction_id,status,merchant_source,merchant_id,merchant_name,category,
         normalization_version,rules_version,category_set_version,category_provenance,
         merchant_provenance,manual_override)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,0)''',
        (transaction_id, 'accepted' if category else 'review',
         identity.get('source', ''), identity.get('id', ''), merchant_name(db, identity),
         category or 'Uncategorized', NORMALIZATION_VERSION, 'paypal-csv-v1', CATEGORY_SET_VERSION,
         json.dumps(provenance),
         json.dumps(outcome or {'source': 'paypal', 'source_rows': source_rows})))
    return transaction_id


def _native(db, group_id, event_key):
    return db.execute('''SELECT * FROM paypal_native_events
        WHERE group_id=? AND event_key=? AND kind='purchase' ''', (group_id, event_key)).fetchone()


def check_allocated_history(db, native):
    """A new CAD contribution must not enter a completed irregular plan without review."""
    if (native['irregular'] and native['group_name'] and has_planning(db)
            and db.execute('SELECT 1 FROM irregular_plans WHERE name=? AND complete=1',
                           (native['group_name'],)).fetchone()):
        raise Conflict(f"Group {native['group_name']} is complete. Reopen its plan or change the "
                       'purchase group before CAD value is established.')


def establish_cad_value(db, group_id, event_key, cad_cents):
    """Give a CAD-less native purchase its actual CAD cost as one ledger expense on its purchase date."""
    native = _native(db, group_id, event_key)
    event = db.execute('SELECT description,date,transaction_id FROM paypal_events WHERE group_id=? AND event_key=?',
                       (group_id, event_key)).fetchone()
    group = db.execute('''SELECT a.id,a.name FROM paypal_groups g JOIN accounts a ON a.id=g.account_id
        WHERE g.id=?''', (group_id,)).fetchone()
    evidence = db.execute('''SELECT s.import_id,s.source_row FROM paypal_native_event_evidence v
        JOIN currency_sources s ON s.id=v.source_id WHERE v.group_id=? AND v.event_key=?
        ORDER BY s.import_id,s.source_row LIMIT 1''', (group_id, event_key)).fetchone()
    cells = source_cells(db, evidence['import_id'], evidence['source_row'])
    transaction_id = insert_merchant_transaction(
        db, evidence['import_id'], dict(group), event['date'], event['description'], cad_cents,
        evidence['source_row'], cells, [evidence['source_row']])
    category = native['category']
    if category != 'Uncategorized' or native['irregular'] or native['group_name']:
        db.execute('UPDATE transactions SET category=?,irregular=?,group_name=? WHERE id=?',
                   (category, native['irregular'], native['group_name'], transaction_id))
    if native['manual_override']:
        db.execute('''UPDATE classification_decisions SET status='accepted',category=?,
            category_provenance=?,manual_override=1 WHERE transaction_id=?''',
            (category, native['category_provenance'] or '{}', transaction_id))
    elif category != 'Uncategorized':
        db.execute('''UPDATE classification_decisions SET status='accepted',category=?,
            category_provenance=? WHERE transaction_id=?''',
            (category, native['category_provenance'] or '{}', transaction_id))
    db.execute('''UPDATE paypal_native_events SET cad_amount_cents=?,cad_authority='matched_charge',
        cad_transaction_id=? WHERE group_id=? AND event_key=?''',
        (cad_cents, transaction_id, group_id, event_key))
    db.execute('UPDATE paypal_events SET transaction_id=? WHERE group_id=? AND event_key=?',
               (transaction_id, group_id, event_key))
    clear_valuation_problem(db, group_id)
    return transaction_id


def clear_valuation_problem(db, group_id):
    """Drop only the CAD-value-unavailable problem; other problems on the group are untouched."""
    group = db.execute('SELECT status,problem_kind FROM paypal_groups WHERE id=?', (group_id,)).fetchone()
    if group and group['status'] == 'resolved' and group['problem_kind'] == 'missing_cad_evidence':
        db.execute('DELETE FROM paypal_group_problems WHERE group_id=?', (group_id,))
        db.execute('''UPDATE paypal_groups SET problem_kind='',reason='',revision=revision+1,
            updated_at=CURRENT_TIMESTAMP WHERE id=?''', (group_id,))


def apply_confirmed_rules(db):
    """Apply current confirmed rules to unprotected CAD-less purchases; returns the number changed."""
    changed = 0
    rows = db.execute('''SELECT n.group_id,n.event_key,n.amount_minor,e.description,a.name account
        FROM paypal_native_events n JOIN paypal_events e ON e.group_id=n.group_id AND e.event_key=n.event_key
        JOIN paypal_groups g ON g.id=n.group_id JOIN accounts a ON a.id=g.account_id
        WHERE n.kind='purchase' AND n.cad_transaction_id IS NULL AND n.manual_override=0
          AND n.category='Uncategorized' ''').fetchall()
    for row in rows:
        evidence = db.execute('''SELECT s.import_id,s.source_row FROM paypal_native_event_evidence v
            JOIN currency_sources s ON s.id=v.source_id WHERE v.group_id=? AND v.event_key=?
            ORDER BY s.import_id,s.source_row LIMIT 1''', (row['group_id'], row['event_key'])).fetchone()
        cells = source_cells(db, evidence['import_id'], evidence['source_row']) if evidence else {}
        category, _, provenance = resolve_category(db, row['description'], row['account'], cells,
                                                   row['amount_minor'])
        if category:
            db.execute('''UPDATE paypal_native_events SET category=?,category_provenance=?,
                review_version=review_version+1 WHERE group_id=? AND event_key=?''',
                (category, json.dumps(provenance), row['group_id'], row['event_key']))
            changed += 1
    return changed


def _matching_states(db):
    from money.currency_candidates import _Calculation
    return {(item['group_id'], item['event_key']): item['state']
            for item in _Calculation(db).purchases()}


def native_purchases(db, *, state='all', offset=0, limit=20):
    """Bounded read of recognized native purchases with distinct review, matching and valuation conditions."""
    if state not in _STATES:
        raise ValueError('State must be all, review, cad_unavailable or matching_needed.')
    integer(offset, 'Offset', 0, 1_000_000)
    integer(limit, 'Limit', 1, 100)
    with read_snapshot(db):
        matching = _matching_states(db)
        items = []
        for row in db.execute('''SELECT n.*,e.description,e.date,g.account_id,g.status group_status,a.name account_name,
                t.category tx_category,t.irregular tx_irregular,t.group_name tx_group,
                t.review_version tx_version,coalesce(d.manual_override,0) tx_manual
            FROM paypal_native_events n
            JOIN paypal_events e ON e.group_id=n.group_id AND e.event_key=n.event_key
            JOIN paypal_groups g ON g.id=n.group_id JOIN accounts a ON a.id=g.account_id
            LEFT JOIN transactions t ON t.id=n.cad_transaction_id
            LEFT JOIN classification_decisions d ON d.transaction_id=t.id
            WHERE n.kind='purchase' ORDER BY e.date DESC,n.group_id,n.event_key'''):
            ledger = row['cad_transaction_id'] is not None
            category = row['tx_category'] if ledger else row['category']
            manual = bool(row['tx_manual'] if ledger else row['manual_override'])
            matching_state = matching.get((row['group_id'], row['event_key']), 'unresolved_group')
            conditions = []
            review = category == 'Uncategorized' and not manual and row['group_status'] == 'resolved'
            if review:
                conditions.append('category_review')
            if matching_state == 'open':
                conditions.append('matching_needed')
            if row['cad_amount_cents'] is None and row['group_status'] == 'resolved':
                conditions.append('cad_value_unavailable')
            items.append({
                'group_id': row['group_id'], 'event_key': row['event_key'], 'date': row['date'],
                'description': row['description'], 'account_id': row['account_id'],
                'account_name': row['account_name'], 'currency': row['currency'],
                'precision': row['precision'], 'amount_minor': row['amount_minor'],
                'cad_amount_cents': row['cad_amount_cents'], 'cad_authority': row['cad_authority'],
                'valuation_status': 'actual_cad' if row['cad_amount_cents'] is not None else 'unavailable',
                'transaction_id': row['cad_transaction_id'], 'category': category,
                'irregular': bool(row['tx_irregular'] if ledger else row['irregular']),
                'group_name': row['tx_group'] if ledger else row['group_name'],
                'review_version': row['tx_version'] if ledger else row['review_version'],
                'manual_override': manual, 'matching_state': matching_state,
                'matching_needed': matching_state == 'open', 'conditions': conditions})
        wanted = {'review': 'category_review', 'cad_unavailable': 'cad_value_unavailable',
                  'matching_needed': 'matching_needed'}.get(state)
        if wanted:
            items = [item for item in items if wanted in item['conditions']]
        return {'state': state, 'offset': offset, 'limit': limit, 'total': len(items),
                'items': items[offset:offset + limit]}


class NativeReview:
    def __init__(self, ledger, workspace_id):
        self.ledger = ledger
        self.db = ledger.db
        self.workspace_id = workspace_id

    def save_category(self, *, group_id, event_key, expected_review_version, category, irregular,
                      group_name, operation_id):
        from money.ledger import Ledger
        for value in (group_id, event_key):
            if not isinstance(value, str) or not re.fullmatch(_KEY, value):
                raise ValueError('Provide a PayPal purchase group ID and event key.')
        integer(expected_review_version, 'Expected review version', 1)
        review = Ledger._review_fields({'kind': 'expense', 'category': category,
                                        'irregular': irregular, 'group_name': group_name})
        payload = dict(group_id=group_id, event_key=event_key,
                       expected_review_version=expected_review_version, category=category,
                       irregular=irregular, group_name=group_name, operation_id=operation_id)

        def save():
            native = _native(self.db, group_id, event_key)
            if native is None:
                raise ValueError('PayPal native purchase was not found.')
            if native['cad_transaction_id'] is not None:
                raise Conflict('This purchase has a CAD ledger transaction. Review it there.')
            if native['review_version'] != expected_review_version:
                raise Conflict('This purchase changed. Reload it and reapply your edit.')
            provenance = canonical({'operation': KIND, 'approval': 'explicit_user',
                                    'operation_id': operation_id, 'group_id': group_id,
                                    'event_key': event_key})
            self.db.execute('''UPDATE paypal_native_events SET category=?,irregular=?,group_name=?,
                manual_override=1,category_provenance=?,review_version=review_version+1
                WHERE group_id=? AND event_key=?''',
                (review['category'], int(review['irregular']), review['group_name'], provenance,
                 group_id, event_key))
            return {'group_id': group_id, 'event_key': event_key, 'category': review['category'],
                    'irregular': review['irregular'], 'group_name': review['group_name'],
                    'manual_override': True, 'review_version': expected_review_version + 1,
                    'workspace_id': self.workspace_id}
        return Planning(self.ledger).mutate(KIND, payload, save)

    def operation(self, identifier):
        found = Planning(self.ledger).operation(identifier)
        if found['receipt'] and found['receipt']['kind'] != KIND:
            raise Conflict('Operation ID belongs to a different request.')
        return dict(found, workspace_id=self.workspace_id)
