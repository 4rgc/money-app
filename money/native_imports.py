"""Explicit native-account imports and protected historical currency corrections."""
import hashlib
import json
import re
import secrets
import time
from collections import Counter
from datetime import datetime, timezone

from money import accounts, foreign_rows
from money.paypal import _CURRENCIES, _money
from money.paypal_reprocessing import _BASELINE_TABLES
from money.planning import Conflict, Planning, canonical, integer, read_snapshot
from money.tabular import read_statement


def native_amount(value, currency, expense_positive=False):
    if currency not in _CURRENCIES or type(expense_positive) is not bool:
        raise ValueError('Select a supported explicit currency and sign convention.')
    text = value.strip()
    if text.startswith('(') and text.endswith(')'):
        text = '-' + text[1:-1]
    match = re.fullmatch(
        r'(?:(?P<sign>[+-]?)\$?|\$(?P<dollar_sign>[+-]))'
        r'(?P<number>[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?P<decimal>\.[0-9]+)?', text)
    if not match:
        raise ValueError('Invalid native amount.')
    signed = (match['sign'] or match['dollar_sign'] or '') + match['number'] + (match['decimal'] or '')
    amount = _money(signed, currency) * (-1 if expense_positive else 1)
    integer(amount, 'Native amount', -(2**53 - 1))
    return amount


def mapped_row(raw, mapping):
    currency = mapping['currency']
    if not isinstance(currency, str) or currency not in _CURRENCIES:
        raise ValueError('Select a supported explicit currency.')
    day = datetime.strptime(raw[mapping['date']].strip(), mapping['date_format']).date()
    description = raw[mapping['description']].strip()
    if not description or len(description) > 2000:
        raise ValueError('Description must be nonempty text up to 2000 characters.')
    result = {
        'currency': currency, 'precision': _CURRENCIES[currency],
        'amount_minor': native_amount(raw[mapping['amount']], currency, mapping['expense_positive']),
        'date': day.isoformat(), 'description': description,
        'source_time': None, 'source_timezone': None, 'timestamp_utc': None,
    }
    if mapping.get('timestamp'):
        stamp = datetime.fromisoformat(raw[mapping['timestamp']].strip())
        if stamp.utcoffset() is None or stamp.date() != day:
            raise ValueError('Timestamp must have an explicit offset and agree with the source date.')
        result.update(source_time=stamp.timetz().isoformat(), source_timezone=stamp.strftime('%z'),
                      timestamp_utc=stamp.astimezone(timezone.utc).isoformat())
    return result


def preview_native(ledger, source, destination, mapping):
    if destination['id'] is None:
        raise ValueError('Select an existing account for a native-currency import.')
    required = {mapping['date'], mapping['description'], mapping['amount']}
    if len(required) != 3:
        raise ValueError('Map date, description and amount to different columns.')
    if mapping.get('timestamp'):
        if not isinstance(mapping['timestamp'], str):
            raise ValueError('Timestamp mapping must name a source column.')
        required.add(mapping['timestamp'])
    source_text = source.removeprefix('\ufeff')
    headers, records = read_statement(source_text, required)
    descriptions = {}
    existing = set()
    for stored in ledger.db.execute('''SELECT s.*,i.source,i.mapping FROM currency_sources s
            JOIN imports i ON i.id=s.import_id WHERE s.account_id=?''', (destination['id'],)):
        if stored['import_id'] not in descriptions:
            column = json.loads(stored['mapping'])['description']
            old_headers, old_rows = read_statement(stored['source'].removeprefix('\ufeff'), {column})
            descriptions[stored['import_id']] = {
                line: dict(zip(old_headers, values))[column].strip() for line, values in old_rows}
        existing.add((stored['source_date'], stored['currency'], stored['amount_minor'],
                      descriptions[stored['import_id']][stored['source_row']]))
    rows = []
    for line, values in records:
        try:
            row = mapped_row(dict(zip(headers, values)), mapping)
        except (ValueError, KeyError, TypeError):
            raise ValueError(f'Row {line}: invalid native currency, date, timestamp or amount.') from None
        row.update(source_row=line, account=destination['name'], amount_cents=None,
                   possible_duplicate=(row['date'], row['currency'], row['amount_minor'],
                                       row['description']) in existing)
        rows.append(row)
    if not rows:
        raise ValueError('No transaction rows found.')
    digest = hashlib.sha256((destination['name'] + '\0' + source_text).encode()).hexdigest()
    ledger.previews = {key: value for key, value in ledger.previews.items()
                       if time.monotonic() - value['created'] < 900}
    if len(ledger.previews) >= 10:
        ledger.previews.pop(next(iter(ledger.previews)))
    token = secrets.token_urlsafe(24)
    ledger.previews[token] = dict(
        adapter='native-account', rows=rows, source=source, mapping=mapping,
        account=destination['name'], account_id=destination['id'], digest=digest,
        revision=ledger.account_revision(destination['name']), created=time.monotonic())
    return {'token': token, 'rows': rows, 'already_imported': bool(ledger.db.execute(
        'SELECT 1 FROM imports WHERE digest=?', (digest,)).fetchone())}


def commit_native(ledger, token, preview, selected):
    if not selected:
        raise ValueError('Select valid, distinct rows.')
    selected_set = set(selected)
    omitted = Counter(row['date'][:7] for index, row in enumerate(preview['rows'])
                      if index not in selected_set)
    with ledger.db:
        ledger.db.execute('BEGIN IMMEDIATE')
        if ledger.db.execute('SELECT 1 FROM imports WHERE digest=?', (preview['digest'],)).fetchone():
            raise ValueError('This file was already imported for this account.')
        if ledger.account_revision(preview['account']) != preview['revision']:
            raise ValueError('This account changed since preview. Preview the file again.')
        destination = accounts.get(ledger.db, preview['account_id'])
        if destination['name'] != preview['account'] or destination['account_type'] != 'regular':
            raise Conflict('The native-account destination changed.')
        batch = ledger.db.execute('''INSERT INTO imports(digest,account,source,mapping,account_id)
            VALUES(?,?,?,?,?)''',
            (preview['digest'], preview['account'], preview['source'],
             json.dumps(preview['mapping']), destination['id'])).lastrowid
        ledger.db.execute('INSERT INTO import_coverage VALUES(?,?)', (batch, json.dumps(dict(omitted))))
        rows = [preview['rows'][index] for index in selected]
        for row in rows:
            ledger.db.execute('''INSERT INTO currency_sources
                (account_id,import_id,source_row,currency,precision,amount_minor,source_date,
                 source_time,source_timezone,timestamp_utc) VALUES(?,?,?,?,?,?,?,?,?,?)''',
                (destination['id'], batch, row['source_row'], row['currency'], row['precision'],
                 row['amount_minor'], row['date'], row['source_time'],
                 row['source_timezone'], row['timestamp_utc']))
        foreign_rows.attach(ledger, batch, destination, rows, preview['mapping'])
        ledger._match_currency_automatically()
    foreign_rows.revalue(ledger)
    del ledger.previews[token]
    return {'imported': len(selected)}


class CurrencyCorrections:
    def __init__(self, ledger, workspace_id):
        self.ledger = ledger
        self.db = ledger.db
        self.workspace_id = workspace_id

    def _baseline(self, transaction_id, currency, include_manual):
        digest = hashlib.sha256(canonical(
            [self.workspace_id, 'source-currency-v1', transaction_id, currency, include_manual]).encode())
        for table in _BASELINE_TABLES:
            digest.update(table.encode())
            for row in self.db.execute(f'SELECT * FROM {table} ORDER BY rowid'):
                digest.update(canonical(list(row)).encode())
        return digest.hexdigest()

    def _proposal(self, transaction_id, currency, include_manual):
        integer(transaction_id, 'Transaction ID', 1)
        if not isinstance(currency, str) or currency not in _CURRENCIES:
            raise ValueError('Select a supported explicit currency.')
        if type(include_manual) is not bool:
            raise ValueError('Protected decision consent must be explicit.')
        transaction = self.db.execute('''SELECT t.*,a.account_type,
            coalesce(d.manual_override,0) manual_override FROM transactions t
            JOIN accounts a ON a.id=t.account_id
            LEFT JOIN classification_decisions d ON d.transaction_id=t.id WHERE t.id=?''',
            (transaction_id,)).fetchone()
        if not transaction:
            raise LookupError('Transaction not found.')
        if transaction['account_type'] != 'regular':
            raise Conflict('PayPal source currency must follow its retained-evidence workflow.')
        if transaction['manual_override'] and not include_manual:
            raise Conflict('Include this protected bank decision explicitly before correcting its currency.')
        if self.db.execute('''SELECT 1 FROM transfer_pairs
            WHERE debit_transaction_id=? OR credit_transaction_id=?
            UNION ALL SELECT 1 FROM paypal_funding_matches WHERE transaction_id=?
            UNION ALL SELECT 1 FROM reimbursement_allocations
                WHERE incoming_transaction_id=? OR expense_transaction_id=?
            UNION ALL SELECT 1 FROM recurring_charges WHERE transaction_id=?''',
            (transaction_id,) * 6).fetchone():
            raise Conflict('Linked financial relationships require separate resolution before currency correction.')
        existing = self.db.execute(
            'SELECT * FROM currency_sources WHERE transaction_id=?', (transaction_id,)).fetchone()
        if existing and self.db.execute('''SELECT 1 FROM paypal_currency_matches WHERE outgoing_source_id=?
            UNION ALL SELECT 1 FROM paypal_native_event_evidence WHERE source_id=?''',
            (existing['id'], existing['id'])).fetchone():
            raise Conflict('Referenced native evidence requires separate relationship resolution.')
        original = self.ledger.transaction_source(transaction_id)
        mapping = dict(original['mapping'], currency=currency)
        mapping.setdefault('expense_positive', False)
        mapping.setdefault('date_format', '%Y-%m-%d')
        mapped = mapped_row(dict(zip(original['headers'], original['values'])), mapping)
        return {
            'workspace_id': self.workspace_id, 'transaction_id': transaction_id,
            'account': transaction['account'], 'include_manual': include_manual,
            'protected': bool(transaction['manual_override']),
            'native_before': dict(existing) if existing else None,
            'native_after': mapped, 'cad_ledger_amount_cents': transaction['amount_cents'],
            'cad_value_cents_after': mapped['amount_minor'] if currency == 'CAD' else None,
            'original_row': original,
        }

    def preview(self, transaction_id, currency, *, include_manual=False):
        with read_snapshot(self.db):
            result = self._proposal(transaction_id, currency, include_manual)
            result['preview_token'] = self._baseline(transaction_id, currency, include_manual)
            return result

    def apply(self, *, transaction_id, currency, include_manual, preview_token, operation_id, confirm):
        if confirm is not True:
            raise ValueError('Explicit source-currency correction confirmation is required.')
        if not isinstance(preview_token, str) or not re.fullmatch('[a-f0-9]{64}', preview_token):
            raise ValueError('Provide a valid source-currency preview token.')
        payload = dict(transaction_id=transaction_id, currency=currency, include_manual=include_manual,
                       preview_token=preview_token, operation_id=operation_id, confirm=confirm)
        def save():
            result = self._proposal(transaction_id, currency, include_manual)
            if preview_token != self._baseline(transaction_id, currency, include_manual):
                raise Conflict('Currency correction baseline changed. Preview current evidence again.')
            row = self.db.execute('SELECT * FROM transactions WHERE id=?', (transaction_id,)).fetchone()
            native = result['native_after']
            self.db.execute('''INSERT INTO currency_sources
                (account_id,import_id,source_row,currency,precision,amount_minor,source_date,
                 source_time,source_timezone,timestamp_utc,transaction_id)
                VALUES(?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(import_id,source_row) DO UPDATE SET
                    currency=excluded.currency,precision=excluded.precision,amount_minor=excluded.amount_minor,
                    source_date=excluded.source_date,source_time=excluded.source_time,
                    source_timezone=excluded.source_timezone,timestamp_utc=excluded.timestamp_utc,
                    transaction_id=excluded.transaction_id,revision=currency_sources.revision+1''',
                (row['account_id'], row['import_id'], row['source_row'],
                 native['currency'], native['precision'], native['amount_minor'], native['date'],
                 native['source_time'], native['source_timezone'], native['timestamp_utc'], transaction_id))
            return result
        return Planning(self.ledger).mutate('source_currency', payload, save)
