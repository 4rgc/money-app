"""Explicit possible-transfer intent and exact owned-account pairing."""
import json

from money import merchant_matching, merchant_rules
from money.merchant_rules import primary_description


_KINDS = ('expense', 'income', 'transfer', 'paypal_transfer', 'investment', 'contribution')


def confirmed_type(db, description, account, institution, source_type='', amount_cents=0,
                  country='', account_type='regular', details=''):
    """The saved type rule for a row; the details are searched when the description has none."""
    found = _confirmed_type_for_text(db, description, account, institution, source_type,
                                     amount_cents, country, account_type)
    if found is None and details and details.strip():
        found = _confirmed_type_for_text(db, details, account, institution, source_type,
                                         amount_cents, country, account_type)
    return found


def _confirmed_type_for_text(db, description, account, institution, source_type, amount_cents,
                             country, account_type):
    country = country if country in ('CA', 'JP') else ''
    veto = merchant_rules.resolve(db, description, account=account, institution=institution)
    if veto and veto.get('status') == 'review':
        return None
    exact = primary_description(description)
    candidate_core = merchant_matching.core(description)
    rows = db.execute('''SELECT * FROM confirmed_transaction_type_rules
        WHERE active=1 AND account_scope IN ('',?)
          AND institution_scope IN ('',?)''', (account, institution)).fetchall()
    matches = []
    direction = ('outflow' if amount_cents < 0 else 'inflow' if amount_cents > 0 else 'zero')
    for row in rows:
        if row['kind'] == 'paypal_transfer' and account_type != 'regular':
            continue
        if row['source_type_scope'] and row['source_type_scope'] != source_type:
            continue
        if row['direction_scope'] and row['direction_scope'] != direction:
            continue
        if row['country_scope'] and row['country_scope'] != country:
            continue
        anchor = row['description']
        matched = (exact == anchor if row['match_scope'] == 'exact' else
                   candidate_core == anchor or merchant_matching.branch_match(anchor, candidate_core))
        if matched:
            matches.append(row)
    if not matches:
        return None
    specificity = max(bool(row['account_scope']) + bool(row['institution_scope'])
               + bool(row['source_type_scope']) + bool(row['direction_scope'])
               + bool(row['country_scope'])
                      for row in matches)
    winners = [row for row in matches if
               bool(row['account_scope']) + bool(row['institution_scope'])
               + bool(row['source_type_scope']) + bool(row['direction_scope'])
               + bool(row['country_scope']) == specificity]
    kinds = {row['kind'] for row in winners}
    return dict(winners[0]) if len(kinds) == 1 else None


def remember_type(db, description, account, institution, kind, *,
                  match_scope='exact', source_type='', direction_scope='', country=''):
    if kind not in _KINDS or match_scope not in ('exact', 'branches'):
        return
    key = (primary_description(description) if match_scope == 'exact'
           else merchant_matching.core(description))
    if not key:
        return
    country = country if country in ('CA', 'JP') else ''
    db.execute('''INSERT INTO confirmed_transaction_type_rules
        (description,account_scope,institution_scope,country_scope,kind,match_scope,
         source_type_scope,direction_scope)
        VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(description,account_scope,institution_scope,country_scope,match_scope,
                     source_type_scope,direction_scope) WHERE deleted=0
        DO UPDATE SET kind=excluded.kind,active=1,revision=revision+1,
          match_scope=excluded.match_scope,source_type_scope=excluded.source_type_scope,
          direction_scope=excluded.direction_scope''',
        (key, account, institution, country, kind, match_scope, source_type, direction_scope))


def status(db, transaction_id):
    row = db.execute('''SELECT t.transfer_intent,t.kind,
        p.debit_transaction_id,p.credit_transaction_id
        FROM transactions t
        LEFT JOIN transfer_pairs p ON p.debit_transaction_id=t.id
                                  OR p.credit_transaction_id=t.id
        WHERE t.id=?''', (transaction_id,)).fetchone()
    if row is None:
        return None, None
    if row['debit_transaction_id'] is not None:
        other = (row['credit_transaction_id'] if row['debit_transaction_id'] == transaction_id
                 else row['debit_transaction_id'])
        return 'paired', other
    if row['transfer_intent']:
        return 'unpaired', None
    if row['kind'] == 'transfer':
        return 'legacy', None
    return None, None


def classify(db, transaction_id, *, transfer, category=None, defer_pairing=False):
    """Persist new intent as an expense, then pair only a unique exact leg."""
    row = db.execute('''SELECT id,account_id,amount_cents,kind,category,transfer_intent
        FROM transactions WHERE id=?''', (transaction_id,)).fetchone()
    if row is None:
        raise ValueError('Transaction not found.')
    existing_pair = db.execute('''SELECT id,debit_transaction_id,credit_transaction_id
        FROM transfer_pairs WHERE debit_transaction_id=? OR credit_transaction_id=?''',
        (transaction_id, transaction_id)).fetchone()

    if not transfer:
        if existing_pair:
            other = (existing_pair['credit_transaction_id']
                     if existing_pair['debit_transaction_id'] == transaction_id
                     else existing_pair['debit_transaction_id'])
            db.execute('DELETE FROM transfer_pairs WHERE id=?', (existing_pair['id'],))
            # The other leg becomes an unmatched expense again, retaining its category.
            db.execute('UPDATE transactions SET transfer_intent=1,review_version=review_version+1 WHERE id=?',
                       (other,))
        db.execute('UPDATE transactions SET transfer_intent=0 WHERE id=?', (transaction_id,))
        return

    if row['amount_cents'] == 0:
        raise ValueError('A zero-amount transaction cannot be classified as Transfer.')
    if row['kind'] == 'transfer' and not row['transfer_intent']:
        # Legacy confirmed Transfers keep their historical reporting behavior.
        return
    if row['transfer_intent']:
        chosen_category = category if category is not None else row['category']
    else:
        chosen_category = category if category not in (None, '', 'Uncategorized') else (
            row['category'] if row['category'] not in ('', 'Uncategorized') else 'Other')
    db.execute('''UPDATE transactions SET kind='expense',category=?,
        transfer_intent=1,review_version=review_version+1 WHERE id=?''',
        (chosen_category, transaction_id))

    if existing_pair or defer_pairing:
        return
    reconcile(db, [transaction_id])


def reconcile(db, transaction_ids, *, exclude_transaction_ids=()):
    """Pair only mutual unique matches, using the complete currently eligible set."""
    changed_ids = set(transaction_ids)
    from money.currency_storage import legacy_cad_exclusions
    excluded = json.dumps(sorted(set(exclude_transaction_ids) | legacy_cad_exclusions(db)))
    pairs = []
    for transaction_id in changed_ids:
        row = db.execute('''SELECT t.id,t.account_id,t.amount_cents
            FROM transactions t
            WHERE t.id=? AND t.transfer_intent=1 AND t.kind='expense'
              AND NOT EXISTS (SELECT 1 FROM json_each(?) blocked
                WHERE CAST(blocked.value AS INTEGER)=t.id)
              AND NOT EXISTS (SELECT 1 FROM transfer_pairs p
                WHERE p.debit_transaction_id=t.id OR p.credit_transaction_id=t.id)''',
            (transaction_id, excluded)).fetchone()
        if row is None:
            continue
        opposite = db.execute('''SELECT count(*) count,min(t.id) id
            FROM transactions t WHERE t.transfer_intent=1 AND t.kind='expense'
              AND t.amount_cents=? AND t.account_id != ?
              AND NOT EXISTS (SELECT 1 FROM json_each(?) blocked
                WHERE CAST(blocked.value AS INTEGER)=t.id)
              AND NOT EXISTS (SELECT 1 FROM transfer_pairs p
                WHERE p.debit_transaction_id=t.id OR p.credit_transaction_id=t.id)''',
            (-row['amount_cents'], row['account_id'], excluded)).fetchone()
        if opposite['count'] != 1:
            continue
        candidate_id = opposite['id']
        candidate = db.execute('SELECT account_id FROM transactions WHERE id=?',
                               (candidate_id,)).fetchone()
        reverse = db.execute('''SELECT count(*) count,min(t.id) id
            FROM transactions t WHERE t.transfer_intent=1 AND t.kind='expense'
              AND t.amount_cents=? AND t.account_id != ?
              AND NOT EXISTS (SELECT 1 FROM json_each(?) blocked
                WHERE CAST(blocked.value AS INTEGER)=t.id)
              AND NOT EXISTS (SELECT 1 FROM transfer_pairs p
                WHERE p.debit_transaction_id=t.id OR p.credit_transaction_id=t.id)''',
            (row['amount_cents'], candidate['account_id'], excluded)).fetchone()
        if reverse['count'] == 1 and reverse['id'] == transaction_id:
            pairs.append((transaction_id, candidate_id))

    inserted = set()
    for transaction_id, candidate_id in pairs:
        if transaction_id in inserted or candidate_id in inserted:
            continue
        debit, credit = ((transaction_id, candidate_id)
                         if db.execute('SELECT amount_cents FROM transactions WHERE id=?',
                                       (transaction_id,)).fetchone()[0] < 0
                         else (candidate_id, transaction_id))
        db.execute('''INSERT INTO transfer_pairs(debit_transaction_id,credit_transaction_id)
            VALUES(?,?)''', (debit, credit))
        inserted.update((transaction_id, candidate_id))
        newly_changed = {identifier for identifier in (transaction_id, candidate_id)
                         if identifier not in changed_ids}
        if newly_changed:
            db.executemany('''UPDATE transactions SET review_version=review_version+1
                WHERE id=?''', [(identifier,) for identifier in newly_changed])
