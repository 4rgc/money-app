"""Import, review and reporting; amounts are signed integer CAD cents."""
import csv
import hashlib
import io
import json
import re
import secrets
import sqlite3
import time
from datetime import datetime
from decimal import Decimal, InvalidOperation


class ReviewConflict(ValueError):
    """The saved review changed after the editor loaded it."""


class Ledger:
    def __init__(self, path):
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self.previews = {}
        self.db.executescript('''
            CREATE TABLE IF NOT EXISTS imports (
                id INTEGER PRIMARY KEY, digest TEXT UNIQUE NOT NULL,
                account TEXT NOT NULL, source TEXT NOT NULL, mapping TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS transactions (
                id INTEGER PRIMARY KEY, import_id INTEGER NOT NULL REFERENCES imports(id),
                source_row INTEGER NOT NULL, account TEXT NOT NULL, date TEXT NOT NULL,
                description TEXT NOT NULL, amount_cents INTEGER NOT NULL,
                category TEXT NOT NULL DEFAULT 'Uncategorized',
                kind TEXT NOT NULL DEFAULT 'unreviewed',
                irregular INTEGER NOT NULL DEFAULT 0, group_name TEXT NOT NULL DEFAULT '');
        ''')

    def transactions(self):
        return [dict(r) for r in self.db.execute('SELECT * FROM transactions ORDER BY date DESC,id DESC')]

    def preview(self, source, account, mapping):
        if not isinstance(source, str) or len(source.encode()) > 2_000_000:
            raise ValueError('Import must be UTF-8 CSV/TSV, at most 2 MB.')
        if not isinstance(account, str) or not account.strip() or len(account) > 100:
            raise ValueError('Enter an account name (up to 100 characters).')
        account = account.strip()
        if not isinstance(mapping, dict):
            raise ValueError('Invalid mapping.')
        m = {'date': 'Date', 'description': 'Description', 'amount': 'Amount',
             'date_format': '%Y-%m-%d', 'expense_positive': False, **mapping}
        if type(m['expense_positive']) is not bool or any(not isinstance(m[k], str) for k in ('date', 'description', 'amount')):
            raise ValueError('Invalid column mapping or sign convention.')
        if m['date_format'] not in ('%Y-%m-%d', '%m/%d/%Y', '%d/%m/%Y'):
            raise ValueError('Select a supported date format.')
        # Keep the source intact while accepting a UTF-8 BOM and all CSV newline conventions.
        source_text = source.removeprefix('\ufeff')
        required = {m['date'], m['description'], m['amount']}
        if len(required) != 3:
            raise ValueError('Map date, description and amount to different columns.')
        readers = []
        errors = []
        for delimiter in (',', '\t'):
            reader = csv.reader(io.StringIO(source_text, newline=''), delimiter=delimiter, strict=True)
            try:
                fields = next(reader, [])
            except csv.Error as e:
                errors.append(e)
                continue
            readers.append((reader, fields))
        candidates = [(reader, fields) for reader, fields in readers if required.issubset(fields)]
        if len(candidates) != 1:
            if candidates:
                raise ValueError('Header matches both CSV and TSV. Use an unambiguous export.')
            if errors and not any(len(fields) > 1 for _, fields in readers):
                raise ValueError(f'Row 1: malformed CSV/TSV header ({errors[0]}).')
            fields = max((fields for _, fields in readers), key=len, default=[])
            raise ValueError('Column names must match the file. Available: ' + ', '.join(fields))
        reader, fields = candidates[0]
        if len(fields) != len(set(fields)):
            raise ValueError('Duplicate column names; use unique headers.')

        revision = self.account_revision(account)
        existing = {tuple(r) for r in self.db.execute(
            'SELECT date, description, amount_cents FROM transactions WHERE account=?', (account,))}
        rows = []
        while True:
            source_row = reader.line_num + 1
            try:
                values = next(reader, None)
            except csv.Error as e:
                raise ValueError(f'Row {source_row}: malformed CSV/TSV ({e}).') from e
            if values is None:
                break
            if not values:
                continue
            if len(rows) >= 10_000:
                raise ValueError('Limit is 10,000 rows per file.')
            if len(values) != len(fields):
                raise ValueError(f'Row {source_row}: wrong number of fields.')
            raw = dict(zip(fields, values))
            try:
                date = datetime.strptime(raw[m['date']].strip(), m['date_format']).date().isoformat()
                amount = raw[m['amount']].strip()
                if amount.startswith('(') and amount.endswith(')'):
                    amount = '-' + amount[1:-1]
                match = re.fullmatch(
                    r'(?:(?P<sign>[+-]?)\$?|\$(?P<dollar_sign>[+-]))'
                    r'(?P<number>[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?P<cents>\.[0-9]{1,2})?', amount)
                if not match:
                    raise ValueError('Invalid CAD amount.')
                sign = match['sign'] or match['dollar_sign'] or ''
                value = Decimal(sign + match['number'].replace(',', '') + (match['cents'] or ''))
                if abs(value) > 1_000_000_000:
                    raise ValueError('Amount exceeds supported CAD range.')
                cents = int(value * 100) * (-1 if m['expense_positive'] else 1)
            except (ValueError, InvalidOperation) as e:
                raise ValueError(f'Row {source_row}: invalid date or amount.') from e
            desc = raw[m['description']].strip()
            if not desc or len(desc) > 2000:
                raise ValueError(f'Row {source_row}: description is empty or too long.')
            rows.append({'source_row': source_row, 'account': account, 'date': date,
                         'description': desc, 'amount_cents': cents,
                         'possible_duplicate': (date, desc, cents) in existing})
        if not rows:
            raise ValueError('No transaction rows found.')
        # Exact file replay is blocked irrespective of mapping changes.
        digest = hashlib.sha256((account + '\0' + source_text).encode()).hexdigest()
        replay = bool(self.db.execute('SELECT 1 FROM imports WHERE digest=?', (digest,)).fetchone())
        self.previews = {k: v for k, v in self.previews.items() if time.monotonic() - v['created'] < 900}
        if len(self.previews) >= 10:
            self.previews.pop(next(iter(self.previews)))
        token = secrets.token_urlsafe(24)
        self.previews[token] = dict(rows=rows, source=source, account=account, mapping=m,
                                    digest=digest, revision=revision, created=time.monotonic())
        return dict(token=token, rows=rows, already_imported=replay)

    def account_revision(self, account):
        return self.db.execute('SELECT max(id) FROM imports WHERE account=?', (account,)).fetchone()[0]

    def commit(self, token, selected):
        p = self.previews.get(token)
        if not p or time.monotonic() - p['created'] >= 900:
            raise ValueError('Preview expired. Preview the file again.')
        if not isinstance(selected, list) or not selected or any(type(i) is not int or i < 0 or i >= len(p['rows']) for i in selected) or len(set(selected)) != len(selected):
            raise ValueError('Select valid, distinct rows.')
        with self.db:
            # Check under the write lock so another app instance cannot slip a commit in.
            self.db.execute('BEGIN IMMEDIATE')
            if self.db.execute('SELECT 1 FROM imports WHERE digest=?', (p['digest'],)).fetchone():
                raise ValueError('This file was already imported for this account.')
            if p['revision'] != self.account_revision(p['account']):
                raise ValueError('This account changed since preview. Preview the file again to review duplicates.')
            batch = self.db.execute('INSERT INTO imports(digest,account,source,mapping) VALUES(?,?,?,?)',
                (p['digest'], p['account'], p['source'], json.dumps(p['mapping']))).lastrowid
            for i in selected:
                row = p['rows'][i]
                self.db.execute('INSERT INTO transactions(import_id,source_row,account,date,description,amount_cents) VALUES(?,?,?,?,?,?)',
                    (batch, row['source_row'], row['account'], row['date'], row['description'], row['amount_cents']))
        del self.previews[token]
        return {'imported': len(selected)}

    @staticmethod
    def _review_fields(fields):
        if not isinstance(fields, dict) or set(fields) != {'kind', 'category', 'irregular', 'group_name'}:
            raise ValueError('Provide kind, category, irregular and group_name.')
        if fields['kind'] not in ('unreviewed', 'expense', 'income', 'transfer', 'investment', 'contribution'):
            raise ValueError('Invalid transaction kind.')
        if type(fields['irregular']) is not bool:
            raise ValueError('Invalid irregular flag.')
        for field in ('category', 'group_name'):
            if not isinstance(fields[field], str) or len(fields[field]) > 100:
                raise ValueError('Category and group must be text up to 100 characters.')
        if not fields['category'].strip():
            raise ValueError('Category cannot be empty.')
        return dict(kind=fields['kind'], category=fields['category'].strip(),
                    irregular=fields['irregular'], group_name=fields['group_name'].strip())

    def update(self, transaction_id, changes, *, expected=None):
        review = self._review_fields(changes)
        sql = 'UPDATE transactions SET kind=?,category=?,irregular=?,group_name=? WHERE id=?'
        parameters = (review['kind'], review['category'], review['irregular'], review['group_name'], transaction_id)
        if expected is not None:
            baseline = self._review_fields(expected)
            sql += ' AND kind=? AND category=? AND irregular=? AND group_name=?'
            parameters += (baseline['kind'], baseline['category'], baseline['irregular'], baseline['group_name'])
        with self.db:
            cursor = self.db.execute(sql, parameters)
            if cursor.rowcount != 1:
                if self.db.execute('SELECT 1 FROM transactions WHERE id=?', (transaction_id,)).fetchone():
                    raise ReviewConflict('This transaction changed in another tab. Load the saved values and reapply your edit.')
                raise ValueError('Transaction not found.')
        return {'updated': transaction_id, 'review': review}

    def summary(self, month='', include_irregular=False):
        return self.report(month, include_irregular)['summary']

    def report(self, month='', include_irregular=False, only_pending=False):
        if month:
            try:
                if not re.fullmatch(r'[0-9]{4}-[0-9]{2}', month):
                    raise ValueError
                datetime.strptime(month + '-01', '%Y-%m-%d')
            except ValueError as e:
                raise ValueError('Month must be YYYY-MM.') from e
        rows = [r for r in self.transactions() if not month or r['date'].startswith(month + '-')]
        categories = {}
        for r in rows:
            if r['kind'] == 'expense' and (include_irregular or not r['irregular']):
                categories[r['category']] = categories.get(r['category'], 0) - r['amount_cents']
        pending = [r for r in rows if r['kind'] == 'unreviewed']
        summary = {'categories': categories, 'total_cents': sum(categories.values()),
                   'unreviewed_count': len(pending), 'mode': 'actual'}
        return {'summary': summary, 'transactions': pending if only_pending else rows}
