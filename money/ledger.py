"""Import, review and reporting; amounts are signed integer CAD cents."""
import csv
import hashlib
import io
import json
import secrets
import re
import sqlite3
import time
from datetime import datetime
from decimal import Decimal, InvalidOperation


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
        header = source.lstrip('\ufeff').splitlines()[0] if source.strip() else ''
        delimiter = '\t' if '\t' in header else ','
        reader = csv.DictReader(io.StringIO(source.lstrip('\ufeff')), delimiter=delimiter)
        fields = reader.fieldnames or []
        if len(fields) != len(set(fields)):
            raise ValueError('Duplicate column names; use unique headers.')
        if any(m[k] not in fields for k in ('date', 'description', 'amount')):
            raise ValueError('Column names must match the file. Available: ' + ', '.join(fields))
        rows = []
        existing = {(r['account'], r['date'], r['description'], r['amount_cents']) for r in self.transactions()}
        for index, raw in enumerate(reader):
            if index >= 10000:
                raise ValueError('Limit is 10,000 rows per file.')
            if None in raw or any(v is None for v in raw.values()):
                raise ValueError(f'Row {index + 2}: wrong number of fields.')
            try:
                date = datetime.strptime(raw[m['date']].strip(), m['date_format']).date().isoformat()
                amount_text = raw[m['amount']].strip().replace('$', '')
                if amount_text.startswith('(') and amount_text.endswith(')'):
                    amount_text = '-' + amount_text[1:-1]
                if not re.fullmatch(r'[+-]?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]{1,2})?', amount_text):
                    raise ValueError('Invalid CAD amount.')
                value = Decimal(amount_text.replace(',', ''))
                if not value.is_finite() or value * 100 != (value * 100).to_integral_value() or abs(value) > 1_000_000_000:
                    raise ValueError('Amount must be finite CAD with at most two decimal places.')
                cents = int(value * 100) * (-1 if m['expense_positive'] else 1)
            except (ValueError, InvalidOperation) as e:
                raise ValueError(f'Row {index + 2}: invalid date or amount.') from e
            desc = raw[m['description']].strip()
            if not desc or len(desc) > 2000:
                raise ValueError(f'Row {index + 2}: description is empty or too long.')
            key = (account, date, desc, cents)
            rows.append({'source_row': index + 2, 'account': account, 'date': date,
                         'description': desc, 'amount_cents': cents, 'possible_duplicate': key in existing})
        if not rows:
            raise ValueError('No transaction rows found.')
        # Exact file replay is blocked irrespective of mapping changes.
        digest = hashlib.sha256((account + '\0' + source).encode()).hexdigest()
        replay = bool(self.db.execute('SELECT 1 FROM imports WHERE digest=?', (digest,)).fetchone())
        self.previews = {k: v for k, v in self.previews.items() if time.monotonic() - v['created'] < 900}
        if len(self.previews) >= 10:
            self.previews.pop(next(iter(self.previews)))
        token = secrets.token_urlsafe(24)
        self.previews[token] = dict(rows=rows, source=source, account=account, mapping=m,
                                    digest=digest, created=time.monotonic())
        return dict(token=token, rows=rows, already_imported=replay)

    def commit(self, token, selected):
        p = self.previews.get(token)
        if not p or time.monotonic() - p['created'] >= 900:
            raise ValueError('Preview expired. Preview the file again.')
        if not isinstance(selected, list) or not selected or any(type(i) is not int or i < 0 or i >= len(p['rows']) for i in selected) or len(set(selected)) != len(selected):
            raise ValueError('Select valid, distinct rows.')
        try:
            with self.db:
                batch = self.db.execute('INSERT INTO imports(digest,account,source,mapping) VALUES(?,?,?,?)',
                    (p['digest'], p['account'], p['source'], json.dumps(p['mapping']))).lastrowid
                for i in selected:
                    row = p['rows'][i]
                    self.db.execute('INSERT INTO transactions(import_id,source_row,account,date,description,amount_cents) VALUES(?,?,?,?,?,?)',
                        (batch, row['source_row'], row['account'], row['date'], row['description'], row['amount_cents']))
        except sqlite3.IntegrityError as e:
            raise ValueError('This file was already imported for this account.') from e
        del self.previews[token]
        return {'imported': len(selected)}

    def update(self, transaction_id, changes):
        if not isinstance(changes, dict) or set(changes) != {'kind', 'category', 'irregular', 'group_name'}:
            raise ValueError('Provide kind, category, irregular and group_name.')
        if changes['kind'] not in ('unreviewed', 'expense', 'income', 'transfer', 'investment', 'contribution'):
            raise ValueError('Invalid transaction kind.')
        if type(changes['irregular']) is not bool:
            raise ValueError('Invalid irregular flag.')
        for k in ('category', 'group_name'):
            if not isinstance(changes[k], str) or len(changes[k]) > 100:
                raise ValueError('Category and group must be text up to 100 characters.')
        if not changes['category'].strip():
            raise ValueError('Category cannot be empty.')
        with self.db:
            cursor = self.db.execute('UPDATE transactions SET kind=?,category=?,irregular=?,group_name=? WHERE id=?',
                (changes['kind'], changes['category'].strip(), int(changes['irregular']), changes['group_name'].strip(), transaction_id))
            if cursor.rowcount != 1:
                raise ValueError('Transaction not found.')
        return {'updated': transaction_id}

    def summary(self, month='', include_irregular=False):
        if month:
            try:
                datetime.strptime(month + '-01', '%Y-%m-%d')
            except ValueError as e:
                raise ValueError('Month must be YYYY-MM.') from e
        rows = [r for r in self.transactions() if not month or r['date'].startswith(month + '-')]
        categories = {}
        for r in rows:
            if r['kind'] == 'expense' and (include_irregular or not r['irregular']):
                categories[r['category']] = categories.get(r['category'], 0) - r['amount_cents']
        return {'categories': categories, 'total_cents': sum(categories.values()),
                'unreviewed_count': sum(r['kind'] == 'unreviewed' for r in rows), 'mode': 'actual'}
