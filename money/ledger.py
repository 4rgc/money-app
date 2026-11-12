"""Import, review and reporting; amounts are signed integer CAD cents."""
import hashlib
import json
import re
import secrets
import sqlite3
import time
from collections import Counter
from datetime import datetime
from decimal import Decimal, InvalidOperation

from money.tabular import read_statement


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
            CREATE TABLE IF NOT EXISTS import_coverage (
                import_id INTEGER PRIMARY KEY REFERENCES imports(id),
                omitted_by_month TEXT);
            CREATE TABLE IF NOT EXISTS transactions (
                id INTEGER PRIMARY KEY, import_id INTEGER NOT NULL REFERENCES imports(id),
                source_row INTEGER NOT NULL, account TEXT NOT NULL, date TEXT NOT NULL,
                description TEXT NOT NULL, amount_cents INTEGER NOT NULL,
                category TEXT NOT NULL DEFAULT 'Uncategorized',
                kind TEXT NOT NULL DEFAULT 'unreviewed',
                irregular INTEGER NOT NULL DEFAULT 0, group_name TEXT NOT NULL DEFAULT '');
        ''')
        self._restore_import_coverage()

    def _restore_import_coverage(self):
        legacy_imports = self.db.execute('''
            SELECT id, source, mapping FROM imports
            WHERE id NOT IN (SELECT import_id FROM import_coverage)
        ''').fetchall()
        if not legacy_imports:
            return
        with self.db:
            for batch in legacy_imports:
                try:
                    mapping = json.loads(batch['mapping'])
                    date_column = mapping['date']
                    required = {date_column, mapping['description'], mapping['amount']}
                    fields, rows = read_statement(batch['source'].removeprefix('\ufeff'), required)
                    date_index = fields.index(date_column)
                    omitted = Counter(
                        datetime.strptime(values[date_index].strip(), mapping['date_format']).date().isoformat()[:7]
                        for _, values in rows
                    )
                    for row in self.db.execute('SELECT date FROM transactions WHERE import_id=?', (batch['id'],)):
                        omitted[row['date'][:7]] -= 1
                    if any(count < 0 for count in omitted.values()):
                        raise ValueError('Stored rows do not match the source periods.')
                    coverage = json.dumps(dict(+omitted))
                except (ValueError, TypeError, KeyError):
                    # Some earlier imports used a more permissive parser.
                    coverage = None
                self.db.execute('INSERT OR IGNORE INTO import_coverage VALUES(?,?)', (batch['id'], coverage))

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
        fields, records = read_statement(source_text, required)
        revision = self.account_revision(account)
        existing = {tuple(r) for r in self.db.execute(
            'SELECT date, description, amount_cents FROM transactions WHERE account=?', (account,))}
        rows = []
        for source_row, values in records:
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
        return dict(token=token, rows=[row.copy() for row in rows], already_imported=replay)

    def account_revision(self, account):
        return self.db.execute('SELECT max(id) FROM imports WHERE account=?', (account,)).fetchone()[0]

    def commit(self, token, selected):
        if not isinstance(token, str):
            raise ValueError('Provide a preview token.')
        p = self.previews.get(token)
        if not p or time.monotonic() - p['created'] >= 900:
            raise ValueError('Preview expired. Preview the file again.')
        if not isinstance(selected, list) or not selected or any(type(i) is not int or i < 0 or i >= len(p['rows']) for i in selected) or len(set(selected)) != len(selected):
            raise ValueError('Select valid, distinct rows.')
        selected_rows = set(selected)
        omitted = Counter(row['date'][:7] for index, row in enumerate(p['rows']) if index not in selected_rows)
        with self.db:
            # Check under the write lock so another app instance cannot slip a commit in.
            self.db.execute('BEGIN IMMEDIATE')
            if self.db.execute('SELECT 1 FROM imports WHERE digest=?', (p['digest'],)).fetchone():
                raise ValueError('This file was already imported for this account.')
            if p['revision'] != self.account_revision(p['account']):
                raise ValueError('This account changed since preview. Preview the file again to review duplicates.')
            batch = self.db.execute('INSERT INTO imports(digest,account,source,mapping) VALUES(?,?,?,?)',
                (p['digest'], p['account'], p['source'], json.dumps(p['mapping']))).lastrowid
            self.db.execute('INSERT INTO import_coverage VALUES(?,?)', (batch, json.dumps(dict(omitted))))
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
        if type(transaction_id) is not int or not 1 <= transaction_id <= 2**63 - 1:
            raise ValueError('Transaction ID must be a positive integer in the supported range.')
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
        if not isinstance(month, str) or type(include_irregular) is not bool or type(only_pending) is not bool:
            raise ValueError('Report filters must be a month string and boolean flags.')
        if month:
            try:
                if not re.fullmatch(r'[0-9]{4}-[0-9]{2}', month):
                    raise ValueError
                datetime.strptime(month + '-01', '%Y-%m-%d')
            except ValueError as e:
                raise ValueError('Month must be YYYY-MM.') from e
        with self.db:
            self.db.execute('BEGIN')
            rows = [r for r in self.transactions() if not month or r['date'].startswith(month + '-')]
            coverage = [row[0] for row in self.db.execute('''
                SELECT omitted_by_month FROM imports
                LEFT JOIN import_coverage ON imports.id = import_coverage.import_id
            ''')]
        omitted = 0
        unknown = 0
        for item in coverage:
            if item is None:
                unknown += 1
            else:
                counts = json.loads(item)
                omitted += counts.get(month, 0) if month else sum(counts.values())
        categories = {}
        for r in rows:
            if r['kind'] == 'expense' and (include_irregular or not r['irregular']):
                categories[r['category']] = categories.get(r['category'], 0) - r['amount_cents']
        pending = [r for r in rows if r['kind'] == 'unreviewed']
        summary = {'categories': categories, 'total_cents': sum(categories.values()),
                   'unreviewed_count': len(pending), 'omitted_count': omitted,
                   'unknown_import_count': unknown, 'mode': 'actual'}
        return {'summary': summary, 'transactions': pending if only_pending else rows}
