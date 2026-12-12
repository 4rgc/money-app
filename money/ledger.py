"""Import, review and reporting; amounts are signed integer CAD cents."""
import hashlib
import json
import re
import secrets
import sqlite3
import time
from collections import Counter, defaultdict
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from money import coverage
from money.schema import migrate
from money import accounts, merchant_rules, transfers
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
        self.automatic_currency_matching = True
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
            d.merchant_name, d.category_provenance, d.merchant_provenance,
            CASE WHEN p.id IS NOT NULL THEN 'paired'
                 WHEN t.transfer_intent=1 THEN 'unpaired'
                 WHEN t.kind='transfer' THEN 'legacy' ELSE NULL END transfer_status,
             CASE WHEN p.id IS NULL THEN NULL
                  WHEN p.debit_transaction_id=t.id THEN p.credit_transaction_id
                  ELSE p.debit_transaction_id END paired_transaction_id,
             CASE WHEN t.paypal_transfer_intent=0 THEN NULL
                  WHEN pf.id IS NOT NULL OR EXISTS(SELECT 1 FROM paypal_currency_matches cm
                       JOIN currency_sources cs ON cs.id=cm.outgoing_source_id
                       WHERE cs.transaction_id=t.id) THEN 'matched'
                  ELSE 'pending' END paypal_transfer_status,
             CASE WHEN t.paypal_transfer_intent=1 THEN 'paypal_transfer'
                  WHEN t.transfer_intent=1 OR t.kind='transfer' THEN 'transfer'
                  ELSE t.kind END transaction_type
            FROM transactions t LEFT JOIN classification_decisions d
              ON d.transaction_id=t.id
            LEFT JOIN transfer_pairs p ON p.debit_transaction_id=t.id
                                       OR p.credit_transaction_id=t.id
            LEFT JOIN paypal_funding_matches pf ON pf.transaction_id=t.id
            ORDER BY t.date DESC,t.id DESC''')]
        for row in rows:
            provenance = row.pop('merchant_provenance', None)
            if provenance:
                try:
                    saved = json.loads(provenance)
                    reason = saved.get('reason') if isinstance(saved, dict) else None
                    if not reason and isinstance(saved, dict) and isinstance(saved.get('outcome'), dict):
                        reason = saved['outcome'].get('reason')
                    if isinstance(reason, str) and reason:
                        row['classification_reason'] = reason
                except (ValueError, TypeError):
                    pass
            row.pop('account_id', None)
            if row.get('paypal_transfer_status') is None:
                row.pop('paypal_transfer_status', None)
            for field in ('transfer_intent', 'paypal_transfer_intent',
                          'type_rule_id', 'type_rule_revision',
                          'type_rule_baseline_kind'):
                row.pop(field, None)
            row['irregular'] = bool(row['irregular'])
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
        evidence = self._source_evidence(row)
        return {'transaction_id': row['id'], 'import_id': row['import_id'],
                'account': row['account'], 'source_row': row['source_row'], **evidence}

    def import_source(self, import_id, source_row):
        """Read one retained row of an import, for source rows that have no transaction record."""
        for name, value in (('Import ID', import_id), ('Source row', source_row)):
            if type(value) is not int or not 1 <= value <= 2**53 - 1:
                raise ValueError(f'{name} must be a positive safe integer.')
        row = self.db.execute('''SELECT id import_id,account,source,mapping FROM imports WHERE id=?''',
                              (import_id,)).fetchone()
        if row is None:
            raise TransactionSourceNotFound('Import not found.')
        evidence = self._source_evidence(dict(row, source_row=source_row))
        return {'import_id': row['import_id'], 'account': row['account'], 'source_row': source_row, **evidence}

    @staticmethod
    def _source_evidence(row):
        try:
            mapping = json.loads(row['mapping'])
            if not isinstance(mapping, dict):
                raise ValueError()
            if mapping.get('adapter') == 'paypal':
                from money.paypal import HEADERS
                columns = list(HEADERS)
            else:
                columns = [mapping[key] for key in ('date', 'description', 'amount')]
                if any(not isinstance(column, str) for column in columns) or len(set(columns)) != 3:
                    raise ValueError()
            headers, records = read_statement(row['source'].removeprefix('\ufeff'), set(columns))
            values = next(values for line, values in records if line == row['source_row'])
        except (ValueError, TypeError, KeyError, AttributeError, StopIteration):
            # Parser errors can contain source headers. Never expose them here.
            raise TransactionSourceUnavailable('Original source evidence is unavailable.') from None
        return {'headers': headers, 'values': values, 'mapping': mapping}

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

    def create_account(self, name, operation_id, account_type='regular'):
        return accounts.create(self.db, name, operation_id, account_type)

    def account_creation(self, operation_id):
        return accounts.creation(self.db, operation_id)

    def preview(self, source, account=None, mapping=None, *, account_id=None):
        if not isinstance(source, str) or len(source.encode()) > 2_000_000:
            raise ValueError('Import must be UTF-8 CSV/TSV, at most 2 MB.')
        destination = accounts.destination(self.db, account, account_id)
        account = destination['name']
        if not isinstance(mapping, dict):
            raise ValueError('Invalid mapping.')
        if 'adapter' in mapping and mapping['adapter'] != 'paypal':
            raise ValueError('Unsupported import adapter.')
        if destination.get('account_type') == 'paypal' and mapping.get('adapter') != 'paypal':
            raise ValueError('Dedicated PayPal accounts require the PayPal adapter.')
        if mapping.get('adapter') == 'paypal':
            return self._preview_paypal(source, destination, mapping)
        m = {'date': 'Date', 'description': 'Description', 'amount': 'Amount',
             'date_format': '%Y-%m-%d', 'expense_positive': False,
             'institution': '', **mapping}
        if type(m['expense_positive']) is not bool or any(not isinstance(m[k], str) for k in ('date', 'description', 'amount')):
            raise ValueError('Invalid column mapping or sign convention.')
        if not isinstance(m['institution'], str) or len(m['institution']) > 100:
            raise ValueError('Institution must be an explicit identifier up to 100 characters.')
        if m['date_format'] not in ('%Y-%m-%d', '%m/%d/%Y', '%d/%m/%Y'):
            raise ValueError('Select a supported date format.')
        if 'currency' in m:
            from money.paypal import _CURRENCIES
            if not isinstance(m['currency'], str) or m['currency'] not in _CURRENCIES:
                raise ValueError('Select a supported explicit currency.')
            if m['currency'] != 'CAD':
                from money.native_imports import preview_native
                return preview_native(self, source, destination, m)
        # Keep the source intact while accepting a UTF-8 BOM and all CSV newline conventions.
        source_text = source.removeprefix('\ufeff')
        required = {m['date'], m['description'], m['amount']}
        if len(required) != 3:
            raise ValueError('Map date, description and amount to different columns.')
        fields, records = read_statement(source_text, required)
        revision = self.account_revision(account)
        rows = self._parse_statement_rows(fields, records, m, account)
        if not rows:
            raise ValueError('No transaction rows found.')
        self._flag_overlap(rows, destination['id'])
        self._attach_place_proofs(rows, m)
        # Exact file replay is blocked irrespective of mapping changes.
        digest = hashlib.sha256((account + '\0' + source_text).encode()).hexdigest()
        replay = bool(self.db.execute('SELECT 1 FROM imports WHERE digest=?', (digest,)).fetchone())
        self.previews = {k: v for k, v in self.previews.items() if time.monotonic() - v['created'] < 900}
        if len(self.previews) >= 10:
            self.previews.pop(next(iter(self.previews)))
        token = secrets.token_urlsafe(24)
        dates = sorted(row['date'] for row in rows)
        covers = {'from': dates[0], 'to': dates[-1]}
        self.previews[token] = dict(rows=rows, source=source, account=account, mapping=m,
                                    account_id=destination['id'], digest=digest, covers=covers,
                                    revision=revision, created=time.monotonic())
        visible_keys=('source_row','account','date','description','amount_cents','possible_duplicate')
        return dict(token=token, rows=[{k:row[k] for k in visible_keys} for row in rows],
                    already_imported=replay, covers=covers)

    @staticmethod
    def _parse_statement_rows(fields, records, m, account):
        """Turn raw statement records into preview rows. Pure: no database access."""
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
            rows.append({'source_row': source_row, 'account': account, 'date': date,
                          'description': desc, 'amount_cents': cents,
                          'possible_duplicate': False,
                           '_merchant_context': merchant_context})
        return rows

    def _flag_overlap(self, rows, account_id):
        """Mark rows that already exist on the account (date, description, amount)."""
        existing = {tuple(r) for r in self.db.execute(
            'SELECT date, description, amount_cents FROM transactions WHERE account_id=?',
            (account_id,))}
        for row in rows:
            row['possible_duplicate'] = (row['date'], row['description'],
                                         row['amount_cents']) in existing

    def _attach_place_proofs(self, rows, m):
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

    def _preview_paypal(self, source, destination, mapping):
        """Preview whole PayPal timestamp groups; never apply generic sign mapping."""
        if destination['id'] is None or destination.get('account_type') != 'paypal':
            raise ValueError('Select an existing dedicated PayPal account.')
        if set(mapping) != {'adapter', 'date_format'}:
            raise ValueError('PayPal mapping accepts only adapter and date format.')
        from money import paypal
        parsed = paypal.parse(source, mapping['date_format'])
        source_text = source.removeprefix('\ufeff')
        digest = hashlib.sha256((destination['name'] + '\0' + source_text).encode()).hexdigest()
        revision = self.account_revision(destination['name'])
        groups = parsed['groups']
        for group in groups:
            group['id'] = self._paypal_group_identity(destination['id'], group)
        replay = bool(self.db.execute('SELECT 1 FROM imports WHERE digest=?', (digest,)).fetchone())
        self.previews = {k: v for k, v in self.previews.items()
                         if time.monotonic() - v['created'] < 900}
        if len(self.previews) >= 10:
            self.previews.pop(next(iter(self.previews)))
        token = secrets.token_urlsafe(24)
        self.previews[token] = dict(
            adapter='paypal', rows=groups, source=source,
            mapping={'adapter': 'paypal', 'adapter_version': paypal.VERSION,
                     'date_format': mapping['date_format'], 'institution': 'PayPal'},
            account=destination['name'], account_id=destination['id'], digest=digest,
            revision=revision, created=time.monotonic())
        counts = {'source_rows': len(parsed['rows']), 'groups': len(groups),
                  'purchases': 0, 'refunds': 0, 'funding': 0,
                  'bookkeeping': 0, 'unresolved': 0}
        for group in groups:
            if group['status'] == 'unresolved':
                counts['unresolved'] += 1
            for event in group['events']:
                count_key = {'purchase': 'purchases', 'refund': 'refunds',
                             'funding': 'funding', 'bookkeeping': 'bookkeeping'}.get(event['kind'])
                if count_key:
                    counts[count_key] += 1
        visible_groups = [{key: group.get(key) for key in (
            'id', 'date', 'time', 'timezone', 'status', 'kind', 'amount_cents',
            'description', 'source_rows', 'reason', 'rows')} for group in groups]
        for visible, group in zip(visible_groups, groups):
            if 'native_currency' in group:
                visible.update({key: group[key] for key in (
                    'native_currency', 'native_amount_minor', 'native_precision', 'valuation_status')})
        return {'token': token, 'already_imported': replay, 'adapter': 'paypal',
                'adapter_version': paypal.VERSION, 'groups': visible_groups, 'counts': counts}

    def _store_range_from_rows(self, batch, rows):
        dates = sorted(row['date'] for row in rows)
        self.db.execute('INSERT INTO import_ranges(import_id,covered_from,covered_to) VALUES(?,?,?)',
                        (batch, dates[0], dates[-1]))

    @staticmethod
    def _covered_range(covers, default):
        """Validate a declared covered range; fall back to the previewed one."""
        if covers is None:
            return default
        if (not isinstance(covers, dict) or set(covers) != {'from', 'to'}
                or any(not isinstance(covers[k], str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', covers[k])
                       for k in covers)):
            raise ValueError('Covered range needs a from and a to date as YYYY-MM-DD.')
        try:
            first, last = (date.fromisoformat(covers[k]) for k in ('from', 'to'))
        except ValueError as e:
            raise ValueError('Covered range holds a date that does not exist.') from e
        if first > last:
            raise ValueError('Covered range must start on or before its end.')
        return {'from': covers['from'], 'to': covers['to']}

    def import_ranges(self):
        """The date range each import covers, per account, oldest first."""
        return [{'import_id': r['import_id'], 'account_id': r['account_id'], 'account': r['account'],
                 'covered_from': r['covered_from'], 'covered_to': r['covered_to'],
                 'inferred': bool(r['inferred']), 'revision': r['revision']}
                for r in self.db.execute('''SELECT i.id AS import_id, i.account_id, i.account,
                    r.covered_from, r.covered_to, r.inferred, r.revision
                    FROM import_ranges r JOIN imports i ON i.id=r.import_id
                    ORDER BY i.account, r.covered_from, r.covered_to, i.id''')]

    def edit_import_range(self, import_id, covers, expected_revision, operation_id):
        return coverage.edit_range(self.db, import_id, covers, expected_revision, operation_id)

    def close_account(self, account_id, closed_on, expected_revision, operation_id):
        return coverage.close_account(self.db, account_id, closed_on, expected_revision, operation_id)

    def coverage_timeline(self, today=None):
        return coverage.timeline(self.db, today or date.today())

    def account_closures(self):
        return coverage.closures(self.db)

    def coverage_receipt(self, operation_id):
        return coverage.receipt(self.db, operation_id)

    def account_revision(self, account):
        destination = accounts.by_name(self.db, account)
        return self.db.execute('SELECT max(id) FROM imports WHERE account_id=?',
                               (destination['id'] if destination else None,)).fetchone()[0]

    def commit(self, token, selected, covers=None):
        if not isinstance(token, str):
            raise ValueError('Provide a preview token.')
        p = self.previews.get(token)
        if not p or time.monotonic() - p['created'] >= 900:
            raise ValueError('Preview expired. Preview the file again.')
        if (not isinstance(selected, list)
                or any(type(i) is not int or i < 0 or i >= len(p['rows']) for i in selected)
                or len(set(selected)) != len(selected)):
            raise ValueError('Select valid, distinct rows.')
        if covers is not None and 'covers' not in p:
            raise ValueError('Only statement previews take a declared covered range.')
        covers = self._covered_range(covers, p.get('covers'))
        if p.get('adapter') == 'paypal':
            if set(selected) != set(range(len(p['rows']))):
                raise ValueError('PayPal import must commit every preview group together.')
            return self._commit_paypal(token, p)
        if p.get('adapter') == 'native-account':
            from money.native_imports import commit_native
            return commit_native(self, token, p, selected)
        if not selected:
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
            self.db.execute('INSERT INTO import_ranges(import_id,covered_from,covered_to) VALUES(?,?,?)',
                            (batch, covers['from'], covers['to']))
            batch_transfer_ids, batch_paypal_transfer_ids = self._store_statement_rows(
                p, selected, batch, destination)
            if batch_transfer_ids:
                transfers.reconcile(self.db, batch_transfer_ids)
            if batch_paypal_transfer_ids:
                self._reconcile_paypal_funding()
            self._match_currency_automatically()
        del self.previews[token]
        return {'imported': len(selected)}

    def _store_statement_rows(self, p, selected, batch, destination):
        """Insert the selected preview rows and their classification evidence.

        Runs inside the caller's transaction; returns the new transfer ids."""
        batch_transfer_ids = []
        batch_paypal_transfer_ids = []
        for i in selected:
            row = p['rows'][i]
            amount = row['amount_cents']
            kind = 'expense' if amount < 0 else 'income' if amount > 0 else 'unreviewed'
            context = row.get('_merchant_context', {})
            saved_type_rule = transfers.confirmed_type(
                self.db, row['description'], row['account'],
                p['mapping'].get('institution', ''), context.get('source_type', ''),
                amount_cents=amount, country=context.get('country', ''),
                account_type=destination['account_type'])
            if saved_type_rule and amount != 0:
                kind = saved_type_rule['kind']
            category = 'Other' if kind in ('transfer', 'paypal_transfer') else 'Uncategorized'
            stored_kind = 'expense' if kind in ('transfer', 'paypal_transfer') else kind
            self.db.execute('INSERT INTO transactions(import_id,source_row,account,date,description,amount_cents,kind,account_id) VALUES(?,?,?,?,?,?,?,?)',
                (batch, row['source_row'], row['account'], row['date'], row['description'], amount,
                 stored_kind, destination['id']))
            transaction_id = self.db.execute('SELECT max(id) FROM transactions').fetchone()[0]
            if kind == 'transfer':
                transfers.classify(self.db, transaction_id, transfer=True,
                                   category=category, defer_pairing=True)
                batch_transfer_ids.append(transaction_id)
            elif kind == 'paypal_transfer':
                self.db.execute('''UPDATE transactions SET paypal_transfer_intent=1,
                    category=? WHERE id=?''', (category, transaction_id))
                batch_paypal_transfer_ids.append(transaction_id)
            if saved_type_rule and amount != 0:
                self.db.execute('''UPDATE transactions SET type_rule_id=?,
                    type_rule_revision=?,type_rule_baseline_kind=? WHERE id=?''',
                    (saved_type_rule['id'], saved_type_rule['revision'],
                     'expense' if amount < 0 else 'income', transaction_id))
            outcome = merchant_rules.resolve(self.db, row['description'], account=row['account'],
                                             institution=p['mapping'].get('institution', ''))
            context=row.get('_merchant_context',{})
            category_rule=None
            if not (outcome and outcome.get('status')=='review') and kind in ('expense','transfer'):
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
                    json.dumps(outcome) if outcome.get('category') else '{}',
                    json.dumps({'source': 'user_rule', 'outcome': outcome}
                               if outcome['status'] == 'review' else {'source': 'user_rule'})))
                # Preserve the signed/imported type; only confirmed expense category evidence applies.
                if outcome['status'] == 'confirmed' and outcome.get('category') and kind in ('expense', 'transfer'):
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
        return batch_transfer_ids, batch_paypal_transfer_ids

    def _commit_paypal(self, token, preview):
        from money import paypal
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            if self.db.execute('SELECT 1 FROM imports WHERE digest=?',
                               (preview['digest'],)).fetchone():
                raise ValueError('This file was already imported for this account.')
            if preview['revision'] != self.account_revision(preview['account']):
                raise ValueError('This account changed since preview. Preview the file again.')
            destination = accounts.get(self.db, preview['account_id'])
            if (destination['name'] != preview['account']
                    or destination['account_type'] != 'paypal'):
                raise ValueError('PayPal destination account changed.')
            batch = self.db.execute(
                'INSERT INTO imports(digest,account,source,mapping,account_id) VALUES(?,?,?,?,?)',
                (preview['digest'], preview['account'], preview['source'],
                 json.dumps(preview['mapping']), destination['id'])).lastrowid
            self.db.execute('INSERT INTO import_coverage VALUES(?,?)',
                             (batch, '{}'))
            self._store_range_from_rows(batch, preview['rows'])
            occurrence = Counter()
            affected_groups = []
            for group in preview['rows']:
                base = self._paypal_group_identity(destination['id'], group)
                ordinal = occurrence[base]
                occurrence[base] += 1
                group_id = base
                affected_groups.append(group_id)
                self.db.execute('''INSERT INTO paypal_groups
                    (id,account_id,date,time,timezone,status,kind,reason,summary,amount_cents,description)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?)
                    ON CONFLICT(id) DO UPDATE SET
                      status=excluded.status,kind=excluded.kind,reason=excluded.reason,
                      summary=excluded.summary,amount_cents=excluded.amount_cents,
                      description=excluded.description,revision=paypal_groups.revision+1,
                      updated_at=CURRENT_TIMESTAMP''',
                    (group_id, destination['id'], group['date'], group['time'], group['timezone'],
                     group['status'], group['kind'], group.get('reason') or '',
                     group.get('description') or group.get('reason') or group['kind'],
                     group.get('amount_cents'), group.get('description') or ''))
                for source_row in group['source_rows']:
                    self.db.execute('''INSERT OR IGNORE INTO paypal_group_evidence
                        (group_id,import_id,source_row) VALUES(?,?,?)''',
                        (group_id, batch, source_row))
                if group['status'] == 'unresolved':
                    self.db.execute('''INSERT INTO paypal_group_problems(group_id,revision,reason)
                        VALUES(?,1,?) ON CONFLICT(group_id) DO UPDATE SET
                        revision=paypal_group_problems.revision+1,reason=excluded.reason,
                        updated_at=CURRENT_TIMESTAMP''', (group_id, group['reason']))
                else:
                    self.db.execute('DELETE FROM paypal_group_problems WHERE group_id=?',
                                    (group_id,))
            # New timestamp groups can supply lifecycle context for previously
            # unresolved groups in overlapping exports.
            affected_groups.extend(row['id'] for row in self.db.execute(
                'SELECT id FROM paypal_groups WHERE account_id=?', (destination['id'],)))
            for group_id in dict.fromkeys(affected_groups):
                self._reprocess_paypal_group(group_id, destination)
            self._reconcile_paypal_funding()
            self._match_currency_automatically()
            del self.previews[token]
        return {'imported': sum(1 for group in preview['rows']
                                for event in group['events']
                                if event['kind'] in ('purchase', 'refund')),
                'adapter': 'paypal', 'group_ids': list(dict.fromkeys(
                    self._paypal_group_identity(destination['id'], group)
                    for group in preview['rows']))}

    @staticmethod
    def _paypal_group_identity(account_id, group):
        return hashlib.sha256(json.dumps(
            ['paypal-group-v1', account_id, group['date'], group['time'], group['timezone']],
            separators=(',', ':')).encode()).hexdigest()

    def _reprocess_paypal_group(self, group_id, destination):
        from money import paypal
        evidence = self.db.execute('''SELECT e.import_id,e.source_row,i.source,i.mapping
            FROM paypal_group_evidence e JOIN imports i ON i.id=e.import_id
            WHERE e.group_id=? ORDER BY e.import_id,e.source_row''', (group_id,)).fetchall()
        grouped_by_import = {}
        group_row = self.db.execute('SELECT date,time,timezone FROM paypal_groups WHERE id=?',
                                    (group_id,)).fetchone()
        for item in evidence:
            if item['import_id'] not in grouped_by_import:
                mapping = json.loads(item['mapping'])
                grouped_by_import[item['import_id']] = (mapping, paypal.parse(
                    item['source'], mapping['date_format']))
        lifecycle_exports = []
        for import_row in self.db.execute('''SELECT source,mapping FROM imports
            WHERE account_id=?''', (destination['id'],)):
            try:
                import_mapping = json.loads(import_row['mapping'])
                if import_mapping.get('adapter') != 'paypal':
                    continue
                lifecycle_exports.append(paypal.parse(
                    import_row['source'], import_mapping['date_format'])['rows'])
            except (ValueError, KeyError, TypeError):
                continue
        # Treat overlapping exports as copies for interpretation only. Preserve
        # maximum within-file multiplicity so genuine duplicate evidence stays
        # ambiguous; raw imports and group evidence are never deduplicated.
        lifecycle_variants = defaultdict(list)
        for export in lifecycle_exports:
            occurrences = defaultdict(list)
            for row in export:
                signature = tuple((key, value) for key, value in row['cells'].items()
                                  if key != 'Status')
                occurrences[signature].append(row)
            for signature, copies in occurrences.items():
                lifecycle_variants[signature].append(copies)
        lifecycle_context = []
        status_rank = {'Pending': 1, 'Completed': 2, 'Reversed': 3, 'Denied': 3,
                       'Canceled': 3, 'Failed': 3}
        for export_copies in lifecycle_variants.values():
            maximum = max(map(len, export_copies))
            for index in range(maximum):
                choices = [copies[index] for copies in export_copies if len(copies) > index]
                lifecycle_context.append(max(
                    choices, key=lambda row: status_rank.get(
                        row['cells']['Status'].strip(), 0)))
        per_import = {}
        for import_id, (_, parsed) in grouped_by_import.items():
            selected = [row for row in parsed['rows']
                        if row['date'] == group_row['date']
                        and row['cells']['Time'].strip() == group_row['time']
                        and row['cells']['TimeZone'].strip() == group_row['timezone']]
            per_import[import_id] = selected

        # Keep the maximum multiplicity seen in any export. When a row's
        # status changes in a later overlapping export, use the strongest
        # known lifecycle state for interpretation while retaining both raw
        # copies through imports and paypal_group_evidence.
        variants = defaultdict(list)
        for import_id, rows in per_import.items():
            occurrences = defaultdict(list)
            for row in rows:
                signature = []
                for key, value in row['cells'].items():
                    if key == 'Status':
                        continue
                    if key == 'Type' and value.strip().rstrip() in (
                            'Bank Deposit to PP Account', 'General Card Deposit'):
                        value = 'PayPal bank-funding deposit'
                    signature.append((key, value))
                signature = tuple(signature)
                occurrences[signature].append((import_id, row))
            for signature, copies in occurrences.items():
                variants[signature].append(copies)
        combined = []
        internal_source = 0
        for signature, export_copies in variants.items():
            maximum = max(map(len, export_copies))
            for index in range(maximum):
                choices = [copies[index] for copies in export_copies if len(copies) > index]
                chosen_import, chosen = max(
                    choices, key=lambda pair: status_rank.get(pair[1]['cells']['Status'].strip(), 0))
                row = dict(chosen)
                row['_source_import_id'] = chosen_import
                row['_original_source_row'] = row['source_row']
                internal_source += 1
                row['source_row'] = internal_source
                combined.append(row)
        if not combined:
            return
        interpretation = paypal.interpret_group(
            (group_row['date'], group_row['time'], group_row['timezone']), combined,
            lifecycle_rows=lifecycle_context)
        all_rows = []
        for item in evidence:
            mapping, parsed = grouped_by_import[item['import_id']]
            found = next((row for row in parsed['rows'] if row['source_row'] == item['source_row']), None)
            if found:
                all_rows.append({'source_row': found['source_row'], 'headers': list(found['cells']),
                                 'values': [found['cells'][header] for header in found['cells']]})
        interpretation['source_rows'] = sorted({item['source_row'] for item in evidence})
        interpretation['rows'] = all_rows
        self.db.execute('''UPDATE paypal_groups SET status=?,kind=?,reason=?,summary=?,
            amount_cents=?,description=?,interpretation_version=?,problem_kind=?,
            revision=revision+1,updated_at=CURRENT_TIMESTAMP
            WHERE id=?''',
            (interpretation['status'], interpretation['kind'], interpretation.get('reason') or '',
             interpretation.get('description') or interpretation.get('reason') or
             interpretation['kind'], interpretation.get('amount_cents'),
              interpretation.get('description') or '', paypal.INTERPRETATION_VERSION,
              interpretation.get('problem_kind') or ('unclassified' if interpretation['status'] == 'unresolved' else ''), group_id))
        if interpretation['status'] == 'unresolved':
            self.db.execute('''INSERT INTO paypal_group_problems(group_id,revision,reason)
                VALUES(?,1,?) ON CONFLICT(group_id) DO UPDATE SET
                revision=paypal_group_problems.revision+1,reason=excluded.reason,
                updated_at=CURRENT_TIMESTAMP''', (group_id, interpretation['reason']))
            self.db.execute('''UPDATE paypal_events SET settlement_eligible=0
                WHERE group_id=? AND kind='funding' ''', (group_id,))
        else:
            self.db.execute('DELETE FROM paypal_group_problems WHERE group_id=?', (group_id,))
        for event in interpretation['events']:
            identity = (['funding', event['date']] if event['kind'] == 'funding' else
                        [event['kind'], event.get('description', ''), event['date']])
            event_key = hashlib.sha256(json.dumps(
                identity, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
            existing = self.db.execute('''SELECT transaction_id FROM paypal_events
                WHERE group_id=? AND event_key=?''', (group_id, event_key)).fetchone()
            prior_merchant = self.db.execute('''SELECT kind,amount_cents,transaction_id FROM paypal_events
                WHERE group_id=? AND kind IN ('purchase','refund') LIMIT 1''',
                (group_id,)).fetchone()
            if (event['kind'] in ('purchase', 'refund') and prior_merchant
                    and (prior_merchant['kind'] != event['kind']
                         or (prior_merchant['amount_cents'] != event.get('amount_cents')
                             and not (prior_merchant['amount_cents'] is None
                                      and prior_merchant['transaction_id'] is None)))):
                self._set_paypal_problem(
                    self.db, group_id,
                    'New PayPal evidence conflicts with an already derived merchant event.')
                continue
            transaction_id = existing['transaction_id'] if existing else None
            if (event['kind'] in ('purchase', 'refund') and transaction_id is None
                    and event.get('amount_cents') is not None):
                source_number = event['evidence'][0]
                matching = next((row for row in combined if row['source_row'] == source_number), None)
                import_id = matching.get('_source_import_id') if matching else None
                if import_id is None:
                    import_id = evidence[0]['import_id']
                source_event = dict(
                    event,
                    evidence=[matching['_original_source_row']] if matching else event['evidence'])
                transaction_id = self._insert_paypal_merchant_event(
                    import_id, destination, interpretation, source_event)
            if event['kind'] == 'funding':
                stale = self.db.execute('''SELECT event_key FROM paypal_events
                    WHERE group_id=? AND kind='funding' AND event_key<>?''',
                    (group_id, event_key)).fetchall()
                for old in stale:
                    self.db.execute('''DELETE FROM paypal_funding_matches
                        WHERE event_group_id=? AND event_key=?''',
                        (group_id, old['event_key']))
                    self.db.execute('''DELETE FROM paypal_events
                        WHERE group_id=? AND event_key=?''', (group_id, old['event_key']))
            self.db.execute('''INSERT INTO paypal_events
                (group_id,event_key,kind,amount_cents,description,date,transaction_id,
                 settlement_eligible) VALUES(?,?,?,?,?,?,?,?)
                 ON CONFLICT(group_id,event_key) DO UPDATE SET
                   settlement_eligible=excluded.settlement_eligible,
                   amount_cents=excluded.amount_cents,
                   transaction_id=coalesce(paypal_events.transaction_id,excluded.transaction_id)''',
                (group_id, event_key, event['kind'], event.get('amount_cents'),
                 event.get('description', ''), event['date'], transaction_id,
                  int(event.get('settlement_eligible', False))))
            if 'native_currency' in interpretation and event['kind'] in ('purchase', 'funding'):
                from money.paypal_native import store_event
                store_event(self.db, group_id, event_key, event, combined, per_import, transaction_id)
        if interpretation.get('valuation_status') == 'missing_cad' and not self.db.execute(
                '''SELECT 1 FROM paypal_native_events WHERE group_id=? AND kind='purchase'
                   AND cad_amount_cents IS NOT NULL''', (group_id,)).fetchone():
            reason = 'CAD value is not established for this native-currency PayPal purchase.'
            self.db.execute('''UPDATE paypal_groups SET problem_kind='missing_cad_evidence',
                reason=? WHERE id=? AND status='resolved' ''', (reason, group_id))
            self.db.execute('''INSERT INTO paypal_group_problems(group_id,revision,reason)
                VALUES(?,1,?) ON CONFLICT(group_id) DO UPDATE SET
                    revision=paypal_group_problems.revision+1,reason=excluded.reason,
                    updated_at=CURRENT_TIMESTAMP''', (group_id, reason))

    def _insert_paypal_merchant_event(self, batch, destination, group, event):
        from money.paypal_native_review import insert_merchant_transaction
        source_row = event['evidence'][0]
        source = next((dict(zip(row['headers'], row['values']))
                       for row in group['rows'] if row['source_row'] == source_row), {})
        return insert_merchant_transaction(
            self.db, batch, destination, event['date'], event['description'], event['amount_cents'],
            source_row, source, group['source_rows'])

    def _match_currency_automatically(self):
        if self.automatic_currency_matching:
            from money.currency_matching import run_automatic
            run_automatic(self.db)

    def _reconcile_paypal_funding(self):
        """Match unique mutual nearest opposite CAD movements within seven days."""
        self.reconcile_paypal_funding(self.db)

    @staticmethod
    def reconcile_paypal_funding(db):
        if db.in_transaction:
            Ledger._reconcile_paypal_funding_locked(db)
        else:
            with db:
                db.execute('BEGIN IMMEDIATE')
                Ledger._reconcile_paypal_funding_locked(db)

    @staticmethod
    def _reconcile_paypal_funding_locked(db):
        old_pairs = {(row['event_group_id'], row['event_key']): row['transaction_id']
                     for row in db.execute('''SELECT event_group_id,event_key,transaction_id
                         FROM paypal_funding_matches''')}
        events = [dict(row) for row in db.execute('''SELECT e.group_id,e.event_key,e.amount_cents,
            e.date,g.account_id FROM paypal_events e JOIN paypal_groups g ON g.id=e.group_id
            WHERE e.kind='funding' AND e.settlement_eligible=1''')]
        banks = [dict(row) for row in db.execute('''SELECT t.id,t.account_id,t.date,t.amount_cents
            FROM transactions t JOIN accounts a ON a.id=t.account_id
            WHERE t.paypal_transfer_intent=1 AND a.account_type='regular' ''')]
        from money.currency_storage import legacy_cad_exclusions
        excluded = legacy_cad_exclusions(db)
        banks = [bank for bank in banks if bank['id'] not in excluded]
        event_candidates = {}
        bank_candidates = {}
        for event in events:
            event_key = (event['group_id'], event['event_key'])
            candidates = []
            for bank in banks:
                if event['account_id'] == bank['account_id'] or event['amount_cents'] != -bank['amount_cents']:
                    continue
                distance = abs((datetime.fromisoformat(event['date']) -
                                datetime.fromisoformat(bank['date'])).days)
                if distance <= 7:
                    candidates.append((distance, bank['id']))
                    bank_candidates.setdefault(bank['id'], []).append((distance, event_key))
            event_candidates[event_key] = candidates

        event_nearest = {}
        for event_key, candidates in event_candidates.items():
            if candidates:
                distance = min(item[0] for item in candidates)
                winners = [identifier for dist, identifier in candidates if dist == distance]
                if len(winners) == 1:
                    event_nearest[event_key] = (winners[0], distance)
        bank_nearest = {}
        bank_tied = set()
        for bank_id, candidates in bank_candidates.items():
            distance = min(item[0] for item in candidates)
            winners = [event_key for dist, event_key in candidates if dist == distance]
            if len(winners) == 1:
                bank_nearest[bank_id] = winners[0]
            else:
                bank_tied.add(bank_id)

        desired = {}
        matched = set()
        for event_key, (bank_id, distance) in event_nearest.items():
            if bank_nearest.get(bank_id) != event_key:
                continue
            desired[event_key] = (bank_id, distance)
            matched.add(event_key)

        # Pairing is derived, not first-confirmation-wins. Recompute the whole
        # eligible pool so a newly classified closer movement can replace a
        # previously unique match. Version every changed leg for draft safety.
        new_pairs = {event_key: value[0] for event_key, value in desired.items()}
        changed_bank_ids = {bank_id for key, bank_id in old_pairs.items()
                            if new_pairs.get(key) != bank_id}
        changed_bank_ids.update(bank_id for key, bank_id in new_pairs.items()
                                if old_pairs.get(key) != bank_id)
        db.execute('DELETE FROM paypal_funding_matches')
        for event_key, (bank_id, distance) in desired.items():
            db.execute('''INSERT INTO paypal_funding_matches
                (event_group_id,event_key,transaction_id,day_distance) VALUES(?,?,?,?)''',
                (event_key[0], event_key[1], bank_id, distance))
        if changed_bank_ids:
            db.executemany('''UPDATE transactions SET review_version=review_version+1
                WHERE id=?''', [(identifier,) for identifier in changed_bank_ids])

        conflicted_groups = set()
        for event_key, candidates in event_candidates.items():
            if not candidates or event_key in matched:
                continue
            distance = min(item[0] for item in candidates)
            nearest_banks = [bank_id for dist, bank_id in candidates if dist == distance]
            ambiguous = len(nearest_banks) > 1
            if not ambiguous and (nearest_banks[0] in bank_tied or
                                  bank_nearest.get(nearest_banks[0]) != event_key):
                ambiguous = True
            if ambiguous:
                conflicted_groups.add(event_key[0])
                Ledger._set_paypal_problem(
                    db, event_key[0],
                    'PayPal funding relationships conflict under the nearest-date policy.')
        for problem in db.execute('''SELECT group_id,reason FROM paypal_group_problems
            WHERE reason LIKE 'PayPal funding relationships%' ''').fetchall():
            group_id = problem['group_id']
            if group_id in conflicted_groups:
                continue
            db.execute('DELETE FROM paypal_group_problems WHERE group_id=?', (group_id,))
            group = db.execute('SELECT kind FROM paypal_groups WHERE id=?',
                                    (group_id,)).fetchone()
            if group and group['kind'] != 'unresolved':
                db.execute('''UPDATE paypal_groups SET status='resolved',reason='',problem_kind='',
                    revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?''', (group_id,))

    @staticmethod
    def _set_paypal_problem(db, group_id, reason):
        db.execute('''INSERT INTO paypal_group_problems(group_id,revision,reason)
            VALUES(?,1,?) ON CONFLICT(group_id) DO UPDATE SET
            revision=paypal_group_problems.revision+1,reason=excluded.reason,
            updated_at=CURRENT_TIMESTAMP''', (group_id, reason))
        db.execute('''UPDATE paypal_groups SET status='unresolved',reason=?,problem_kind='conflicting_relationships',
            revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?''',
            (reason, group_id))

    def paypal_problems(self):
        rows = self.db.execute('''SELECT g.id,
            coalesce(p.revision,g.revision) revision,
            coalesce(p.reason,g.reason) reason,g.problem_kind,g.summary,a.name account,g.date,
            g.status='resolved' AND g.problem_kind='missing_cad_evidence' AND EXISTS(
                SELECT 1 FROM paypal_native_events n WHERE n.group_id=g.id AND n.kind='purchase'
                AND n.cad_amount_cents IS NULL) valuation_only,
            group_concat(DISTINCT e.source_row) source_rows
            FROM paypal_groups g JOIN accounts a ON a.id=g.account_id
            LEFT JOIN paypal_group_problems p ON p.group_id=g.id
            LEFT JOIN paypal_group_evidence e ON e.group_id=g.id
            WHERE g.status='unresolved' OR p.group_id IS NOT NULL
            GROUP BY g.id ORDER BY g.date DESC,g.id''').fetchall()
        return {'problems': [
            {'id': row['id'], 'revision': row['revision'], 'reason': row['reason'],
             'problem_kind': row['problem_kind'] or 'unclassified',
             'condition': 'cad_value_unavailable' if row['valuation_only'] else 'processing_problem',
             'summary': row['summary'], 'account': row['account'], 'date': row['date'],
             'source_rows': sorted({int(value) for value in
                                    (row['source_rows'] or '').split(',') if value})}
            for row in rows]}

    def paypal_group(self, group_id):
        if not isinstance(group_id, str) or len(group_id) != 64 or any(
                char not in '0123456789abcdef' for char in group_id):
            raise ValueError('Provide one PayPal group ID.')
        group = self.db.execute('''SELECT g.*,a.name account,
            coalesce(p.revision,g.revision) problem_revision,
            coalesce(p.reason,g.reason) current_reason
            FROM paypal_groups g JOIN accounts a ON a.id=g.account_id
            LEFT JOIN paypal_group_problems p ON p.group_id=g.id WHERE g.id=?''',
            (group_id,)).fetchone()
        if not group:
            raise LookupError('PayPal group not found.')
        rows = []
        for evidence in self.db.execute('''SELECT e.import_id,e.source_row,i.source,i.mapping
            FROM paypal_group_evidence e JOIN imports i ON i.id=e.import_id
            WHERE e.group_id=? ORDER BY e.import_id,e.source_row''', (group_id,)):
            try:
                from money.paypal import HEADERS
                headers, records = read_statement(
                    evidence['source'].removeprefix('\ufeff'), set(HEADERS))
                values = next(values for line, values in records if line == evidence['source_row'])
            except (ValueError, StopIteration):
                continue
            rows.append({'import_id': evidence['import_id'], 'source_row': evidence['source_row'],
                         'headers': headers, 'values': values})
        transaction_ids = [row[0] for row in self.db.execute(
            'SELECT transaction_id FROM paypal_events WHERE group_id=? AND transaction_id IS NOT NULL',
            (group_id,))]
        funding = []
        for event in self.db.execute('''SELECT e.event_key,e.date,e.amount_cents,
                e.settlement_eligible,m.transaction_id,m.day_distance,
                t.account,t.date bank_date,t.amount_cents bank_amount
            FROM paypal_events e
            LEFT JOIN paypal_funding_matches m
              ON m.event_group_id=e.group_id AND m.event_key=e.event_key
            LEFT JOIN transactions t ON t.id=m.transaction_id
            WHERE e.group_id=? AND e.kind='funding'
            ORDER BY e.date,e.event_key''', (group_id,)):
            funding.append({
                'event_key': event['event_key'],
                'date': event['date'],
                'amount_cents': event['amount_cents'],
                'settlement_eligible': bool(event['settlement_eligible']),
                'status': 'matched' if event['transaction_id'] is not None else (
                    'unresolved' if group['current_reason'] and
                    group['current_reason'].startswith('PayPal funding relationships')
                    else 'pending'),
                'matched_transaction_id': event['transaction_id'],
                'matched_account': event['account'],
                'matched_date': event['bank_date'],
                'matched_amount_cents': event['bank_amount'],
                'day_distance': event['day_distance'],
            })
        matched_transaction_ids = [event['matched_transaction_id'] for event in funding
                                   if event['matched_transaction_id'] is not None]
        funding_status = (
            'none' if not funding else
            'unresolved' if any(event['status'] == 'unresolved' for event in funding) else
            'matched' if all(event['status'] == 'matched' for event in funding) else
            'pending')
        result = {'id': group['id'], 'revision': group['problem_revision'],
                'interpretation_version': group['interpretation_version'],
                'problem_kind': group['problem_kind'] or None,
                'status': group['status'], 'kind': group['kind'],
                'reason': group['current_reason'] or None, 'summary': group['summary'],
                'account': group['account'], 'date': group['date'], 'time': group['time'],
                'timezone': group['timezone'], 'amount_cents': group['amount_cents'],
                'transaction_ids': transaction_ids, 'funding': funding,
                'funding_status': funding_status,
                'matched_transaction_ids': matched_transaction_ids,
                'source_rows': sorted({row['source_row'] for row in rows}), 'rows': rows}
        from money.paypal_native import purchase
        native = purchase(self.db, group_id)
        if native:
            result['native_purchase'] = native
        return result

    def import_status(self, account_id, digest):
        destination = accounts.get(self.db, account_id)
        if not isinstance(digest, str) or len(digest) != 64 or any(
                char not in '0123456789abcdef' for char in digest):
            raise ValueError('Provide one SHA-256 import digest.')
        row = self.db.execute('''SELECT id,mapping FROM imports
            WHERE digest=? AND account_id=?''', (digest, account_id)).fetchone()
        if not row:
            return {'finalized': False, 'import_id': None, 'adapter': None, 'group_ids': []}
        mapping = json.loads(row['mapping'])
        adapter = 'paypal' if mapping.get('adapter') == 'paypal' else 'generic'
        group_ids = []
        if adapter == 'paypal':
            group_ids = [item[0] for item in self.db.execute('''SELECT e.group_id
                FROM paypal_group_evidence e JOIN paypal_groups g ON g.id=e.group_id
                WHERE e.import_id=? GROUP BY e.group_id
                ORDER BY min(e.source_row)''', (row['id'],))]
        return {'finalized': True, 'import_id': row['id'], 'adapter': adapter,
                'group_ids': group_ids}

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
        if fields['kind'] not in ('unreviewed', 'expense', 'income', 'transfer',
                                  'paypal_transfer', 'investment', 'contribution'):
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

    def update(self, transaction_id, changes, *, expected=None, expected_review_version=None):
        if type(transaction_id) is not int or not 1 <= transaction_id <= 2**63 - 1:
            raise ValueError('Transaction ID must be a positive integer in the supported range.')
        if expected_review_version is not None and (
                type(expected_review_version) is not int or expected_review_version < 0):
            raise ValueError('Expected review version must be a non-negative integer.')
        review = self._review_fields(changes)
        if review['kind'] == 'paypal_transfer' and review['category'] == 'Uncategorized':
            review['category'] = 'Other'
        sql = '''UPDATE transactions SET kind=?,category=?,irregular=?,group_name=?,
                 review_version=review_version+1 WHERE id=?'''
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            from money.planning import guard_review_edit
            guard_review_edit(self.db, transaction_id, review)
            current_transfer_status = transfers.status(self.db, transaction_id)[0]
            legacy_transfer = current_transfer_status == 'legacy'
            preserve_legacy_intent = (
                expected_review_version is None
                and review['kind'] == 'expense'
                and current_transfer_status in ('unpaired', 'paired'))
            stored_kind = ('transfer' if legacy_transfer and review['kind'] == 'transfer'
                           else 'expense' if review['kind'] in ('transfer', 'paypal_transfer')
                           else review['kind'])
            parameters = (stored_kind, review['category'], review['irregular'],
                          review['group_name'], transaction_id)
            update_sql = sql
            if expected is not None:
                baseline = self._review_fields(expected)
                update_sql += ' AND kind=? AND category=? AND irregular=? AND group_name=?'
                baseline_kind = ('transfer' if legacy_transfer and baseline['kind'] == 'transfer'
                                 else 'expense' if baseline['kind'] == 'paypal_transfer'
                                 else 'expense' if baseline['kind'] == 'transfer'
                                 else baseline['kind'])
                parameters += (baseline_kind, baseline['category'],
                               baseline['irregular'], baseline['group_name'])
            if expected_review_version is not None:
                update_sql += ' AND review_version=?'
                parameters += (expected_review_version,)
            # Keep the review's separate classification provenance in step with
            # a deliberate edit; derived jobs never overwrite this decision.
            cursor = self.db.execute(update_sql, parameters)
            if cursor.rowcount != 1:
                if self.db.execute('SELECT 1 FROM transactions WHERE id=?', (transaction_id,)).fetchone():
                    raise ReviewConflict('This transaction changed in another tab. Load the saved values and reapply your edit.')
                raise ValueError('Transaction not found.')
            self.db.execute('UPDATE transactions SET paypal_transfer_intent=? WHERE id=?',
                            (int(review['kind'] == 'paypal_transfer'), transaction_id))
            transfers.classify(self.db, transaction_id,
                               transfer=review['kind'] == 'transfer' or preserve_legacy_intent,
                               category=review['category'])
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
            self._reconcile_paypal_funding()
            persisted = self.db.execute('''SELECT kind,category,irregular,group_name,review_version
                FROM transactions WHERE id=?''', (transaction_id,)).fetchone()
            state, paired_id = transfers.status(self.db, transaction_id)
        return {'updated': transaction_id,
                'review': {'kind': persisted['kind'], 'category': persisted['category'],
                           'irregular': bool(persisted['irregular']),
                           'group_name': persisted['group_name']},
                 'transaction_type': ('paypal_transfer' if review['kind'] == 'paypal_transfer'
                                      else 'transfer' if state in ('unpaired', 'paired', 'legacy')
                                      else persisted['kind']),
                'transfer_status': state, 'paired_transaction_id': paired_id,
                'review_version': persisted['review_version']}

    def review_transfers(self):
        return [row for row in self.transactions()
                if row.get('transfer_status') == 'unpaired']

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
        from money.reporting import Reporting
        return Reporting(self).legacy_report(month, include_irregular, only_pending)
