"""Read-only rule evidence distinguishes recorded decisions from potential matches."""
import hashlib
import json

from money import merchant_matching, transfers
from money.planning import canonical, integer
from money.tabular import read_statement


def category_scope_matches(rule, transaction, mapping, evidence, scope=None):
    country = evidence.get('country') or ''
    country = {'ca': 'CA', 'canada': 'CA', 'can': 'CA', 'jp': 'JP', 'japan': 'JP'}.get(
        country.strip().casefold(), '') if isinstance(country, str) else ''
    candidate = merchant_matching.core(transaction['description'], evidence.get('location', ''))
    amount = transaction['amount_cents']
    direction = 'outflow' if amount < 0 else 'inflow' if amount > 0 else 'zero'
    return (
        (candidate == rule['core'] or (scope or rule['match_scope']) == 'branches'
         and merchant_matching.branch_match(rule['core'], candidate))
        and transaction['account'] == rule['account_scope']
        and mapping.get('institution', '') == rule['institution_scope']
        and country == rule['country_scope']
        and direction == rule['direction_scope']
        and evidence.get('source_type', '') == rule['source_type_scope'])


def type_rule_impacts(rows, rule_id):
    return {
        'protected': sum(bool(row['manual_override'] or row['legacy']
            or row['type_rule_id'] not in (None, rule_id)) for row in rows),
        'derived': sum(row['type_rule_id'] == rule_id and not row['manual_override'] for row in rows),
        'pending': sum(row['type_rule_id'] is None and not row['manual_override']
                       and not row['legacy'] for row in rows)}


def _ledger_rows(jobs, db):
    rows = db.execute('''SELECT t.*,i.mapping,
        coalesce(d.manual_override,0) manual_override,
        coalesce(d.status,'') decision_status,
        coalesce(d.category_provenance,'{}') category_provenance,
        a.account_type,p.debit_transaction_id,pm.transaction_id matched_paypal_id
        FROM transactions t JOIN imports i ON i.id=t.import_id
        JOIN accounts a ON a.id=t.account_id
        LEFT JOIN classification_decisions d ON d.transaction_id=t.id
        LEFT JOIN transfer_pairs p ON p.debit_transaction_id=t.id OR p.credit_transaction_id=t.id
        LEFT JOIN paypal_funding_matches pm ON pm.transaction_id=t.id
        ORDER BY t.date DESC,t.id DESC''').fetchall()
    imports = {}
    result = []
    for saved in rows:
        row = dict(saved)
        if row['import_id'] not in imports:
            mapping = json.loads(row['mapping'])
            columns = jobs._source_columns(mapping)
            source = db.execute('SELECT source FROM imports WHERE id=?',
                                (row['import_id'],)).fetchone()[0]
            headers, source_rows = read_statement(source.removeprefix('\ufeff'),
                {columns['date'], columns['description'], columns['amount']})
            imports[row['import_id']] = (mapping,
                {index: dict(zip(headers, values)) for index, values in source_rows},
                hashlib.sha256(source.encode()).hexdigest())
        mapping, source_rows, digest = imports[row['import_id']]
        evidence = merchant_matching.ledger_context(source_rows.get(row['source_row'], {}))
        result.append((row, mapping, evidence, digest))
    return result


def _sample_records(jobs, db, rule):
    from money.categorization_jobs import Conflict, _country
    from pathlib import Path
    path = Path(jobs.sample_labels_path)
    source_hash = hashlib.sha256(path.read_bytes()).hexdigest()
    if source_hash != rule['source_hash']:
        raise Conflict('Prepared sample source changed. Reload its review workspace.')
    samples = jobs._samples()
    if samples is None or hashlib.sha256(path.read_bytes()).hexdigest() != source_hash:
        raise Conflict('Prepared sample source changed while inspecting evidence.')
    decisions = {row['evidence_id']: dict(row) for row in db.execute(
        'SELECT * FROM sample_category_decisions WHERE source_hash=?', (source_hash,))}
    excluded = {merchant_matching.alias_key(row[0]) for row in db.execute(
        'SELECT description FROM confirmed_merchant_aliases WHERE rule_id=? AND active=0',
        (rule['id'],))}
    records, fingerprints = [], []
    for item in sorted(samples, key=lambda item: item['evidence_id']):
        saved = decisions.get(item['evidence_id'])
        judgment = json.loads(saved['judgment']) if saved else {}
        applied = (judgment.get('source') == 'confirmed_category_rule'
                   and judgment.get('rule_id') == rule['id'])
        candidate = merchant_matching.core(item['description'], item.get('location', ''))
        matches = (
            (candidate == rule['core'] or rule['match_scope'] == 'branches'
             and merchant_matching.branch_match(rule['core'], candidate))
            and not rule['account_scope'] and not rule['institution_scope']
            and (_country(item.get('country')) or '') == rule['country_scope']
            and (item.get('amount_direction') or 'unknown') == rule['direction_scope']
            and item.get('source_type', '') == rule['source_type_scope']
            and merchant_matching.alias_key(item['description']) not in excluded)
        if not applied and not matches:
            continue
        protected = bool(saved and not applied)
        eligible = False
        if protected:
            reason = 'Protected sample decision; matching does not overwrite it.'
        elif not rule['active'] or rule['deleted']:
            reason = 'Rule is paused or deleted; it cannot be reused.'
        elif applied:
            reason = 'Current sample judgment records this rule.'
        else:
            winner = jobs._confirmed_sample_rule(item, dict(item, source_hash=source_hash), db)
            eligible = bool(winner and winner['id'] == rule['id'])
            reason = ('Eligible pending sample decision.' if eligible else
                      'Conflicting authority or additional matching evidence requires review.')
        records.append({
            'record_kind': 'sample_evidence', 'transaction_id': None,
            'evidence_id': item['evidence_id'], 'date': None, 'account': None,
            'amount_cents': None, 'transaction_type': None, 'review_version': None,
            'description': item['description'], 'location': item.get('location', ''),
            'country': item.get('country', ''),
            'category': saved['category'] if saved else 'Uncategorized',
            'applied': bool(applied), 'matches': bool(matches), 'protected': protected,
            'eligible': eligible, 'reason': reason})
        fingerprints.append(saved['judgment'] if saved else '')
    return records, [source_hash, *fingerprints], source_hash


def inspect_rule(jobs, db, rule_kind, rule_id, revision, source='ledger', view='applied',
                 offset=0, limit=20, snapshot_id=None):
    from money.categorization_jobs import Conflict, _country
    integer(rule_id, 'Rule ID', 1)
    integer(revision, 'Rule revision', 1)
    integer(offset, 'Offset', 0, 1_000_000)
    integer(limit, 'Limit', 1, 100)
    if (rule_kind not in ('category', 'type') or source not in ('ledger', 'samples')
            or (rule_kind == 'type' and source != 'ledger')
            or view not in ('applied', 'matches')):
        raise ValueError('Invalid rule inspection scope.')
    if snapshot_id is not None and (not isinstance(snapshot_id, str) or len(snapshot_id) != 64):
        raise ValueError('Invalid rule inspection snapshot.')
    table = 'confirmed_category_rules' if rule_kind == 'category' else 'confirmed_transaction_type_rules'
    rule = (db.execute('SELECT * FROM confirmed_category_rules WHERE id=? AND source=?',
                       (rule_id, source)).fetchone() if rule_kind == 'category' else
            db.execute('SELECT * FROM confirmed_transaction_type_rules WHERE id=?',
                       (rule_id,)).fetchone())
    if not rule or rule['revision'] != revision:
        raise Conflict('Rule changed. Reload Rules before inspecting transactions.')
    if rule_kind == 'category':
        preview = jobs._rule_change(source, rule_id, revision, 'delete', None, None, None,
                                    commit=False, _connection=db, _memberships=True)
        type_matches = {}
    else:
        type_matches = {row['id']: row for row in jobs._matching_type_rule_rows(db, rule)}
        impacts = type_rule_impacts(list(type_matches.values()), rule_id)
        preview = {'affected_pending': impacts['pending'], 'affected_automatic': impacts['derived'],
                   'protected_manual': impacts['protected'], 'type_baselines': type_matches}
    excluded = {merchant_matching.alias_key(row[0]) for row in db.execute(
        'SELECT description FROM confirmed_merchant_aliases WHERE rule_id=? AND active=0',
        (rule_id,))} if rule_kind == 'category' else set()
    records = []
    evidence_fingerprints = []
    source_hash = None
    if source == 'samples':
        records, evidence_fingerprints, source_hash = _sample_records(jobs, db, rule)
    for row, mapping, evidence, digest in (_ledger_rows(jobs, db) if source == 'ledger' else []):
        provenance = json.loads(row['category_provenance'])
        applied = (not row['manual_override'] and
                   (row['decision_status'] == 'accepted'
                    and provenance.get('source') == 'confirmed_category_rule'
                    and provenance.get('rule_id') == rule_id if rule_kind == 'category'
                    else row['type_rule_id'] == rule_id))
        matches = ((category_scope_matches(rule, row, mapping, evidence)
                    and merchant_matching.alias_key(row['description']) not in excluded)
                   if rule_kind == 'category' else row['id'] in type_matches)
        if not applied and not matches:
            continue
        protected = bool(row['manual_override'])
        if rule_kind == 'type' and row['id'] in type_matches:
            protected = protected or bool(type_matches[row['id']]['legacy']
                or row['type_rule_id'] not in (None, rule_id))
        eligible = False
        if protected:
            reason = 'Protected manual or linked decision.'
        elif not rule['active'] or rule['deleted']:
            reason = 'Rule is paused or deleted; it cannot be reused.'
        elif applied:
            reason = 'Current decision records this rule.'
        elif rule_kind == 'type':
            winner = transfers.confirmed_type(db, row['description'], row['account'],
                mapping.get('institution', ''), evidence.get('source_type', ''),
                row['amount_cents'], _country(evidence.get('country')) or '', row['account_type'],
                details=row.get('details', ''))
            eligible = bool(winner and winner['id'] == rule_id)
            reason = ('Eligible pending type decision.' if eligible else
                      'Conflicting authority or additional matching evidence requires review.')
        elif row['kind'] != 'expense' or row['debit_transaction_id'] is not None or row['matched_paypal_id'] is not None:
            reason = 'Transaction type or reconciled movement is not eligible for category reuse.'
        elif row['category'] != 'Uncategorized':
            reason = 'Current classification has another source; matching does not overwrite it.'
        else:
            winner = jobs._confirmed_rule(evidence, row, db=db)
            eligible = bool(winner and winner['id'] == rule_id)
            reason = ('Eligible pending category decision.' if eligible else
                      'Conflicting authority or additional matching evidence requires review.')
        transaction_type = ('paypal_transfer' if row['paypal_transfer_intent'] else
                            'transfer' if row['transfer_intent'] or row['kind'] == 'transfer'
                            else row['kind'])
        records.append({
            'transaction_id': row['id'], 'date': row['date'], 'account': row['account'],
            'evidence_id': None, 'record_kind': 'transaction',
            'description': row['description'], 'amount_cents': row['amount_cents'],
            'category': row['category'], 'transaction_type': transaction_type,
            'review_version': row['review_version'], 'applied': bool(applied),
            'matches': bool(matches), 'protected': protected,
            'eligible': eligible, 'reason': reason})
        evidence_fingerprints.append(digest)
    relevant_rules = [dict(row) for row in db.execute(f'SELECT * FROM {table} ORDER BY id')]
    identity = hashlib.sha256(canonical([rule_kind, source, view, dict(rule),
        records, evidence_fingerprints, relevant_rules, preview]).encode()).hexdigest()
    if snapshot_id is not None and snapshot_id != identity:
        raise Conflict('Rule inspection changed. Refresh this view before continuing.')
    selected = [row for row in records if row[view if view == 'applied' else 'matches']]
    return {'source': source, 'source_hash': source_hash, 'rule_kind': rule_kind,
            'rule_id': rule_id, 'revision': revision, 'view': view, 'snapshot_id': identity,
            'offset': offset, 'limit': limit, 'total': len(selected),
            'counts': {'applied': sum(row['applied'] for row in records),
                       'matching': sum(row['matches'] for row in records),
                       'protected': sum(row['protected'] and row['matches'] for row in records),
                       'eligible': sum(row['eligible'] for row in records)},
            'preview_impacts': {'pending': preview['affected_pending'],
                                'derived': preview['affected_automatic'],
                                'protected': preview['protected_manual']},
            'items': selected[offset:offset + limit]}
