"""Persist native PayPal evidence without fabricating a CAD transaction."""
import json

from money.planning import Conflict


def _signature(row):
    cells = dict(row['cells'])
    cells.pop('Status', None)
    if cells['Type'].strip().rstrip() in ('Bank Deposit to PP Account', 'General Card Deposit'):
        cells['Type'] = 'PayPal bank-funding deposit'
    return tuple(sorted(cells.items()))


def store_event(db, group_id, event_key, event, combined, per_import, transaction_id):
    members = [row for row in combined if row['source_row'] in event['evidence']]
    primary = next(row for row in combined if row['source_row'] == event['evidence'][0])
    currency = primary['currency']
    native_amount = primary['amount_minor']
    precision = 0 if currency == 'JPY' else 2
    cad = event['amount_cents']
    authority = None if cad is None else 'source_cad' if currency == 'CAD' else 'paypal_conversion'
    prior = db.execute('''SELECT * FROM paypal_native_events
        WHERE group_id=? AND event_key=?''', (group_id, event_key)).fetchone()
    if prior and (prior['currency'] != currency or prior['amount_minor'] != native_amount
                  or prior['precision'] != precision):
        raise Conflict('New evidence contradicts the retained native PayPal amount or currency.')
    if prior and prior['cad_authority'] == 'matched_charge' and cad is None:
        cad, authority = prior['cad_amount_cents'], 'matched_charge'
        transaction_id = None
    if prior and prior['cad_amount_cents'] is not None and prior['cad_amount_cents'] != cad:
        raise Conflict('New evidence contradicts an established CAD valuation.')
    category, provenance = 'Uncategorized', ''
    if not prior and event['kind'] == 'purchase' and cad is None:
        from money.paypal_native_review import resolve_category
        account = db.execute('''SELECT a.name FROM paypal_groups g JOIN accounts a ON a.id=g.account_id
            WHERE g.id=?''', (group_id,)).fetchone()[0]
        found, _, saved = resolve_category(db, event['description'], account, primary['cells'],
                                           native_amount)
        if found:
            category, provenance = found, json.dumps(saved)
    db.execute('''INSERT INTO paypal_native_events
        (group_id,event_key,kind,currency,precision,amount_minor,
         cad_amount_cents,cad_authority,cad_transaction_id,category,category_provenance)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(group_id,event_key) DO UPDATE SET
            cad_amount_cents=excluded.cad_amount_cents,cad_authority=excluded.cad_authority,
            cad_transaction_id=coalesce(paypal_native_events.cad_transaction_id,excluded.cad_transaction_id)''',
        (group_id, event_key, event['kind'], currency, precision, native_amount,
         cad, authority, transaction_id if cad is not None else None, category, provenance or None))
    signatures = {_signature(row) for row in members}
    transaction = db.execute(
        'SELECT import_id,source_row FROM transactions WHERE id=?', (transaction_id,)).fetchone()
    account_id = db.execute('SELECT account_id FROM paypal_groups WHERE id=?', (group_id,)).fetchone()[0]
    for import_id, rows in per_import.items():
        for row in rows:
            if _signature(row) not in signatures:
                continue
            linked_transaction = (transaction_id if transaction and
                                  tuple(transaction) == (import_id, row['source_row']) else None)
            expected = (row['currency'], 0 if row['currency'] == 'JPY' else 2,
                        row['amount_minor'], row['date'])
            source = db.execute('''SELECT id,currency,precision,amount_minor,source_date
                FROM currency_sources WHERE import_id=? AND source_row=?''',
                (import_id, row['source_row'])).fetchone()
            if source and tuple(source)[1:] != expected:
                raise Conflict('Retained source currency requires an explicit correction preview.')
            if not source:
                source_id = db.execute('''INSERT INTO currency_sources
                    (account_id,import_id,source_row,currency,precision,amount_minor,source_date,
                     source_time,source_timezone,transaction_id)
                    VALUES(?,?,?,?,?,?,?,?,?,?)''',
                    (account_id, import_id, row['source_row'], *expected,
                     row['cells']['Time'].strip(), row['cells']['TimeZone'].strip(),
                     linked_transaction)).lastrowid
            else:
                source_id = source['id']
            db.execute('''INSERT OR IGNORE INTO paypal_native_event_evidence
                (group_id,event_key,source_id) VALUES(?,?,?)''',
                (group_id, event_key, source_id))


def purchase(db, group_id):
    row = db.execute('''SELECT event_key,currency,precision,amount_minor,cad_amount_cents,
        cad_authority,cad_transaction_id,category,irregular,group_name,review_version,manual_override
        FROM paypal_native_events WHERE group_id=? AND kind='purchase' ''',
        (group_id,)).fetchone()
    return dict(row) if row else None
