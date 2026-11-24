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

from money.schema import migrate
from money import accounts, merchant_rules
from money.merchant_decision import resolve_merchant
from money import merchant_matching
from money.tabular import read_statement


class ReviewConflict(ValueError):
    """The saved review changed after the editor loaded it."""


class TransactionSourceNotFound(LookupError):
    """No transaction exists for the requested source evidence."""


class TransactionSourceUnavailable(ValueError):
    """Retained legacy evidence cannot be read safely."""


class Ledger:
    def __init__(self, path, merchant_index_path=None):
        self.merchant_index_path = str(merchant_index_path) if merchant_index_path else None
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self.previews = {}
        try:
            self.db.execute('PRAGMA foreign_keys = ON')
            migrate(self.db)
        except Exception:
            self.db.close()
            raise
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
        rows = [dict(r) for r in self.db.execute('''SELECT t.*,
            d.status AS classification_status, d.merchant_source, d.merchant_id,
            d.merchant_name, d.category_provenance
            FROM transactions t LEFT JOIN classification_decisions d
              ON d.transaction_id=t.id ORDER BY t.date DESC,t.id DESC''')]
        for row in rows:
            row.pop('review_version', None)
            row.pop('account_id', None)
            if row['classification_status'] is None:
                for key in ('classification_status', 'merchant_source', 'merchant_id',
                            'merchant_name', 'category_provenance'):
                    del row[key]
        return rows

    def transaction_source(self, transaction_id):
        """Read one retained source row without changing source or review data."""
        if type(transaction_id) is not int or not 1 <= transaction_id <= 2**53 - 1:
            raise ValueError('Transaction ID must be a positive safe integer.')
        row = self.db.execute('''SELECT t.id,t.import_id,t.account,t.source_row,
            i.source,i.mapping FROM transactions t
            LEFT JOIN imports i ON i.id=t.import_id WHERE t.id=?''',
            (transaction_id,)).fetchone()
        if row is None:
            raise TransactionSourceNotFound('Transaction not found.')
        try:
            mapping = json.loads(row['mapping'])
            if not isinstance(mapping, dict):
                raise ValueError()
            columns = [mapping[key] for key in ('date', 'description', 'amount')]
            if any(not isinstance(column, str) for column in columns) or len(set(columns)) != 3:
                raise ValueError()
            headers, records = read_statement(row['source'].removeprefix('\ufeff'), set(columns))
            values = next(values for line, values in records if line == row['source_row'])
        except (ValueError, TypeError, KeyError, AttributeError, StopIteration):
            # Parser errors can contain source headers. Never expose them here.
            raise TransactionSourceUnavailable('Original source evidence is unavailable.') from None
        return {'transaction_id': row['id'], 'import_id': row['import_id'],
                'account': row['account'], 'source_row': row['source_row'],
                'headers': headers, 'values': values, 'mapping': mapping}

    def create_merchant(self, name, country=''):
        with self.db:
            return merchant_rules.create_merchant(self.db, name, country)

    def user_merchants(self):
        return [dict(source='user', id=str(row['id']), name=row['canonical_name'],
                     country=row['country'])
                for row in self.db.execute(
                    'SELECT id,canonical_name,country FROM user_merchants ORDER BY canonical_name,id')]

    def save_merchant_rule(self, **rule):
        with self.db:
            return merchant_rules.save_rule(self.db, **rule)

    def resolve_merchant_rule(self, description, *, account='', institution='', merchant=None):
        return merchant_rules.resolve(self.db, description, account=account,
                                      institution=institution, merchant=merchant)

    def resolve_merchant_decision(self, description, index, *, account='', institution='',
                                  country=None, adapter=None, history=None, limit=10,
                                  retrieval=None, merchant=None):
        rule = self.resolve_merchant_rule(description, account=account, institution=institution,
                                           merchant=merchant)
        if rule and rule['status'] == 'review':
            return {'status': 'review', 'intent': 'uncertain', 'candidate_id': None,
                    'reason': rule['reason'], 'auto_accepted': False,
                    'provenance': 'user_rule', 'category': rule.get('category'),
                    'category_provenance': 'user_rule' if rule.get('category') else None}
        confirmed = None
        if rule and rule.get('merchant'):
            merchant = rule['merchant']
            confirmed = {'status': 'confirmed',
                         'candidate_id': (merchant['id'] if merchant['source'] == 'public'
                                          else f"user:{merchant['id']}"),
                         'reason': 'confirmed_user_rule'}
        result = resolve_merchant(description, index, country=country, confirmed=confirmed,
                                  adapter=adapter, history=history, limit=limit,
                                  retrieval=retrieval)
        result['category'] = rule.get('category') if rule else None
        result['category_provenance'] = 'user_rule' if rule and rule.get('category') else None
        return result

    def accounts(self):
        return accounts.list_accounts(self.db)

    def create_account(self, name, operation_id):
        return accounts.create(self.db, name, operation_id)

    def account_creation(self, operation_id):
        return accounts.creation(self.db, operation_id)

    def preview(self, source, account=None, mapping=None, *, account_id=None):
        if not isinstance(source, str) or len(source.encode()) > 2_000_000:
            raise ValueError('Import must be UTF-8 CSV/TSV, at most 2 MB.')
        destination = accounts.destination(self.db, account, account_id)
        account = destination['name']
        if not isinstance(mapping, dict):
            raise ValueError('Invalid mapping.')
        m = {'date': 'Date', 'description': 'Description', 'amount': 'Amount',
             'date_format': '%Y-%m-%d', 'expense_positive': False,
             'institution': '', **mapping}
        if type(m['expense_positive']) is not bool or any(not isinstance(m[k], str) for k in ('date', 'description', 'amount')):
            raise ValueError('Invalid column mapping or sign convention.')
        if not isinstance(m['institution'], str) or len(m['institution']) > 100:
            raise ValueError('Institution must be an explicit identifier up to 100 characters.')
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
            'SELECT date, description, amount_cents FROM transactions WHERE account_id=?',
            (destination['id'],))}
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
            merchant_context = merchant_matching.ledger_context(raw)
            country = merchant_context['country']
            rows.append({'source_row': source_row, 'account': account, 'date': date,
                          'description': desc, 'amount_cents': cents,
                          'possible_duplicate': (date, desc, cents) in existing,
                           '_merchant_context': merchant_context})
        if not rows:
            raise ValueError('No transaction rows found.')
        if self.merchant_index_path:
            from money.merchant_index import branch_proof_is_current
            place_cache={}
            for row in rows:
                context=row['_merchant_context']
                direction=('outflow' if row['amount_cents']<0 else
                           'inflow' if row['amount_cents']>0 else 'zero')
                proof_key=(row['description'],context['location'],row['account'],
                           m.get('institution',''),context['country'],direction,
                           context['source_type'])
                if proof_key not in place_cache:
                    place_cache[proof_key] = merchant_matching.branch_place_proofs(
                        self.db, description=row['description'],location=context['location'],
                        account=row['account'],institution=m.get('institution',''),
                        country=context['country'],direction=direction,
                        source_type=context['source_type'],index_path=self.merchant_index_path)
                row['_places_proofs']=place_cache[proof_key]
        # Exact file replay is blocked irrespective of mapping changes.
        digest = hashlib.sha256((account + '\0' + source_text).encode()).hexdigest()
        replay = bool(self.db.execute('SELECT 1 FROM imports WHERE digest=?', (digest,)).fetchone())
        self.previews = {k: v for k, v in self.previews.items() if time.monotonic() - v['created'] < 900}
        if len(self.previews) >= 10:
            self.previews.pop(next(iter(self.previews)))
        token = secrets.token_urlsafe(24)
        self.previews[token] = dict(rows=rows, source=source, account=account, mapping=m,
                                    account_id=destination['id'], digest=digest,
                                    revision=revision, created=time.monotonic())
        visible_keys=('source_row','account','date','description','amount_cents','possible_duplicate')
        return dict(token=token, rows=[{k:row[k] for k in visible_keys} for row in rows],
                    already_imported=replay)

    def account_revision(self, account):
        destination = accounts.by_name(self.db, account)
        return self.db.execute('SELECT max(id) FROM imports WHERE account_id=?',
                               (destination['id'] if destination else None,)).fetchone()[0]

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
            destination = (accounts.get(self.db, p['account_id']) if p['account_id'] is not None
                           else accounts.resolve_or_create(self.db, p['account']))
            if destination['name'] != p['account']:
                raise ValueError('Account ID and name do not match.')
            batch = self.db.execute('INSERT INTO imports(digest,account,source,mapping,account_id) VALUES(?,?,?,?,?)',
                (p['digest'], p['account'], p['source'], json.dumps(p['mapping']),
                 destination['id'])).lastrowid
            self.db.execute('INSERT INTO import_coverage VALUES(?,?)', (batch, json.dumps(dict(omitted))))
            for i in selected:
                row = p['rows'][i]
                amount = row['amount_cents']
                kind = 'expense' if amount < 0 else 'income' if amount > 0 else 'unreviewed'
                self.db.execute('INSERT INTO transactions(import_id,source_row,account,date,description,amount_cents,kind,account_id) VALUES(?,?,?,?,?,?,?,?)',
                    (batch, row['source_row'], row['account'], row['date'], row['description'], amount,
                     kind, destination['id']))
                outcome = merchant_rules.resolve(self.db, row['description'], account=row['account'],
                                                 institution=p['mapping'].get('institution', ''))
                context=row.get('_merchant_context',{})
                category_rule=None
                if not (outcome and outcome.get('status')=='review') and kind=='expense':
                    direction='outflow' if amount<0 else 'inflow' if amount>0 else 'zero'
                    places_proofs=dict(row.get('_places_proofs',{}))
                    if self.merchant_index_path:
                        from money.merchant_index import branch_proof_is_current
                        places_proofs={key:proof for key,proof in places_proofs.items()
                                       if branch_proof_is_current(self.merchant_index_path,proof)}
                    candidate=merchant_matching.confirmed_category_for(
                        self.db,description=row['description'],location=context.get('location',''),
                        account=row['account'],institution=p['mapping'].get('institution',''),
                        country=context.get('country',''),direction=direction,
                        source_type=context.get('source_type',''),
                        places_proofs=places_proofs,
                        places_required=bool(self.merchant_index_path))
                    if candidate and not (outcome and outcome.get('category')
                                         and outcome['category']!=candidate['category']):
                        category_rule=candidate
                        self.db.execute('UPDATE transactions SET category=? WHERE id=(SELECT max(id) FROM transactions)',
                                        (candidate['category'],))
                if outcome:
                    identity = outcome.get('merchant') or {}
                    status = 'accepted' if outcome['status'] == 'confirmed' else 'review'
                    self.db.execute('''INSERT INTO classification_decisions
                      (transaction_id,status,merchant_source,merchant_id,merchant_name,category,
                       normalization_version,rules_version,category_set_version,category_provenance,
                       merchant_provenance)
                      VALUES((SELECT max(id) FROM transactions),?,?,?,?,?,?,?,?,?,?)''',
                      (status, identity.get('source', ''), identity.get('id', ''),
                       self._merchant_name(identity), outcome.get('category') or 'Uncategorized',
                       merchant_rules.NORMALIZATION_VERSION, 'user-rules-v1', 'user-defined',
                       json.dumps(outcome), json.dumps({'source': 'user_rule'})))
                    # Preserve the signed/imported type; only confirmed expense category evidence applies.
                    if outcome['status'] == 'confirmed' and outcome.get('category') and kind == 'expense':
                        self.db.execute('UPDATE transactions SET category=? WHERE id=(SELECT max(id) FROM transactions)',
                                        (outcome['category'],))
                if category_rule:
                    from money.categorization import CATEGORY_SET_VERSION
                    from money.normalization import NORMALIZATION_VERSION
                    provenance=json.dumps({'source':'confirmed_category_rule','rule_id':category_rule['id'],
                                            'revision':category_rule['revision'],
                                            'matching_version':category_rule['matching_version'],
                                            'match_scope':category_rule['match_scope'],
                                            'match_method':category_rule.get('_match_method','exact_core'),
                                            'places_evidence':category_rule.get('_places_evidence',
                                                {'status':'not_consulted','method':'exact_core'})})
                    existing_decision=self.db.execute(
                        'SELECT 1 FROM classification_decisions WHERE transaction_id=(SELECT max(id) FROM transactions)'
                    ).fetchone()
                    if existing_decision:
                        self.db.execute('''UPDATE classification_decisions SET status='accepted',category=?,
                          category_provenance=?,manual_override=0,category_confidence=NULL,
                          updated_at=CURRENT_TIMESTAMP WHERE transaction_id=(SELECT max(id) FROM transactions)''',
                          (category_rule['category'],provenance))
                    else:
                        self.db.execute('''INSERT INTO classification_decisions
                      (transaction_id,status,category,normalization_version,rules_version,
                       category_set_version,category_provenance,manual_override)
                      VALUES((SELECT max(id) FROM transactions),'accepted',?,?,'confirmed-category-v1',?,?,0)''',
                          (category_rule['category'],NORMALIZATION_VERSION,CATEGORY_SET_VERSION,provenance))
        del self.previews[token]
        return {'imported': len(selected)}

    def _merchant_name(self, identity):
        if identity.get('source') == 'user' and identity.get('id', '').isdecimal():
            row = self.db.execute('SELECT canonical_name FROM user_merchants WHERE id=?',
                                  (int(identity['id']),)).fetchone()
            return row['canonical_name'] if row else ''
        return ''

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
        sql = '''UPDATE transactions SET kind=?,category=?,irregular=?,group_name=?,
                 review_version=review_version+1 WHERE id=?'''
        parameters = (review['kind'], review['category'], review['irregular'], review['group_name'], transaction_id)
        if expected is not None:
            baseline = self._review_fields(expected)
            sql += ' AND kind=? AND category=? AND irregular=? AND group_name=?'
            parameters += (baseline['kind'], baseline['category'], baseline['irregular'], baseline['group_name'])
        with self.db:
            # Keep the review's separate classification provenance in step with
            # a deliberate edit; derived jobs never overwrite this decision.
            cursor = self.db.execute(sql, parameters)
            if cursor.rowcount != 1:
                if self.db.execute('SELECT 1 FROM transactions WHERE id=?', (transaction_id,)).fetchone():
                    raise ReviewConflict('This transaction changed in another tab. Load the saved values and reapply your edit.')
                raise ValueError('Transaction not found.')
            self.db.execute('''UPDATE classification_decisions SET manual_override=1,
                updated_at=CURRENT_TIMESTAMP WHERE transaction_id=?''', (transaction_id,))
            if not self.db.execute('SELECT 1 FROM classification_decisions WHERE transaction_id=?',
                                   (transaction_id,)).fetchone():
                from money.categorization import CATEGORY_SET_VERSION
                from money.normalization import NORMALIZATION_VERSION
                self.db.execute('''INSERT INTO classification_decisions
                    (transaction_id,status,category,normalization_version,rules_version,
                     category_set_version,category_provenance,manual_override)
                    VALUES(?,'review',?,?,'user-rules-v1',?,'{}',1)''',
                    (transaction_id, review['category'], NORMALIZATION_VERSION,
                     CATEGORY_SET_VERSION))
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
        pending = [r for r in rows if r['kind'] == 'unreviewed' or
                   (r['kind'] == 'expense' and r['category'] == 'Uncategorized')]
        category_review = [r for r in rows if r['kind'] == 'expense' and
                           r['category'] == 'Uncategorized']
        summary = {'categories': categories, 'total_cents': sum(categories.values()),
                   'unreviewed_count': len(pending), 'omitted_count': omitted,
                   'category_review_count': len(category_review),
                   'unknown_import_count': unknown, 'mode': 'actual'}
        return {'summary': summary, 'transactions': pending if only_pending else rows}
