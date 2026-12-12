"""Durable local plans and explicit expense-offset relationships."""
import hashlib
import json
import re
from contextlib import contextmanager
from datetime import date

from money.categorization import CATEGORIES


class Conflict(ValueError):
    """A financial draft no longer matches its saved baseline."""


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False)


def unique_json_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate JSON fields are not allowed.')
        result[key] = value
    return result


@contextmanager
def read_snapshot(db):
    owns_transaction = not db.in_transaction
    if owns_transaction:
        db.execute('BEGIN')
    try:
        yield
    finally:
        if owns_transaction:
            db.rollback()


def integer(value, name, minimum=0, maximum=2**53 - 1):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f'{name} must be an integer from {minimum} to {maximum}.')
    return value


def month(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}', value):
        raise ValueError('Month must be YYYY-MM.')
    date.fromisoformat(value + '-01')
    return value


def text(value, name, maximum=100):
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError(f'{name} must be nonempty text up to {maximum} characters.')
    return value.strip()


def operation_id(value):
    if not isinstance(value, str) or not re.fullmatch('[0-9a-f]{32}', value):
        raise ValueError('Operation ID must be 32 lowercase hexadecimal characters.')
    return value


def checked_money(value):
    if isinstance(value, dict):
        for key, item in value.items():
            if key.endswith('_cents') and item is not None:
                integer(item, key, -(2**53 - 1))
            else:
                checked_money(item)
    elif isinstance(value, list):
        for item in value:
            checked_money(item)
    return value


def migrate_planning(db):
    statements = (
        '''CREATE TABLE IF NOT EXISTS planning_receipts (
            operation_id TEXT PRIMARY KEY, kind TEXT NOT NULL,
            payload_hash TEXT NOT NULL, result TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)''',
        '''CREATE TABLE IF NOT EXISTS monthly_budgets (
            month TEXT PRIMARY KEY, revision INTEGER NOT NULL,
            planned_income_cents INTEGER, category_targets TEXT NOT NULL)''',
        '''CREATE TABLE IF NOT EXISTS irregular_plans (
            id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
            start_year INTEGER NOT NULL, planned_cents INTEGER NOT NULL,
            complete INTEGER NOT NULL CHECK(complete IN (0,1)),
            revision INTEGER NOT NULL)''',
        '''CREATE TABLE IF NOT EXISTS reimbursement_sets (
            incoming_transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id),
            revision INTEGER NOT NULL, remainder_kind TEXT NOT NULL
                CHECK(remainder_kind IN ('expense','income','unreviewed')))''',
        '''CREATE TABLE IF NOT EXISTS reimbursement_allocations (
            incoming_transaction_id INTEGER NOT NULL REFERENCES reimbursement_sets(incoming_transaction_id),
            expense_transaction_id INTEGER NOT NULL REFERENCES transactions(id),
            amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
            PRIMARY KEY(incoming_transaction_id,expense_transaction_id),
            CHECK(incoming_transaction_id!=expense_transaction_id))''',
        '''CREATE TABLE IF NOT EXISTS recurring_obligations (
            id INTEGER PRIMARY KEY, revision INTEGER NOT NULL,
            name TEXT NOT NULL, section TEXT NOT NULL CHECK(section IN ('bill','subscription')),
            cadence TEXT NOT NULL CHECK(cadence IN ('monthly','yearly')),
            amount_cents INTEGER NOT NULL CHECK(amount_cents>0), anchor_date TEXT NOT NULL,
            category TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','paused')))''',
        '''CREATE TABLE IF NOT EXISTS recurring_charges (
            transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id),
            obligation_id INTEGER NOT NULL REFERENCES recurring_obligations(id))''',
        '''CREATE INDEX IF NOT EXISTS reimbursement_expense ON reimbursement_allocations(expense_transaction_id)''',
        '''CREATE TRIGGER IF NOT EXISTS planning_relationship_review_guard
            BEFORE UPDATE OF kind,category,irregular,group_name ON transactions
            WHEN (NEW.kind!=OLD.kind OR NEW.category!=OLD.category OR NEW.irregular!=OLD.irregular
              OR NEW.group_name!=OLD.group_name)
              AND (EXISTS(SELECT 1 FROM reimbursement_allocations
                    WHERE incoming_transaction_id=OLD.id OR expense_transaction_id=OLD.id)
                OR EXISTS(SELECT 1 FROM recurring_charges WHERE transaction_id=OLD.id))
            BEGIN SELECT RAISE(ABORT,'Resolve financial relationships before changing review fields'); END''',
    )
    for statement in statements:
        db.execute(statement)
    db.execute("""UPDATE import_coverage SET omitted_by_month='{}' WHERE import_id IN (
        SELECT DISTINCT import_id FROM paypal_group_evidence)""")


def has_planning(db):
    return db.execute("SELECT 1 FROM sqlite_master WHERE name='planning_receipts'").fetchone() is not None


def protect_review(db, identifier):
    from money.categorization import CATEGORY_SET_VERSION
    from money.normalization import NORMALIZATION_VERSION
    db.execute('''INSERT INTO classification_decisions
        (transaction_id,status,category,normalization_version,rules_version,category_set_version,manual_override)
        SELECT id,'review',category,?,'user-rules-v1',?,1 FROM transactions WHERE id=?
        ON CONFLICT(transaction_id) DO UPDATE SET manual_override=1''',
        (NORMALIZATION_VERSION, CATEGORY_SET_VERSION, identifier))


class Planning:
    def __init__(self, ledger):
        self.ledger = ledger
        self.db = ledger.db

    def operation(self, identifier):
        operation_id(identifier)
        row = self.db.execute('SELECT kind,result FROM planning_receipts WHERE operation_id=?',
                              (identifier,)).fetchone()
        return {'status': 'saved', 'receipt': json.loads(row['result'])} if row else {
            'status': 'absent', 'receipt': None}

    def mutate(self, kind, payload, save):
        identifier = operation_id(payload.get('operation_id'))
        digest = hashlib.sha256(canonical(payload).encode()).hexdigest()
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            old = self.db.execute('SELECT * FROM planning_receipts WHERE operation_id=?',
                                  (identifier,)).fetchone()
            if old:
                if old['kind'] != kind or old['payload_hash'] != digest:
                    raise Conflict('Operation ID was already used for a different request.')
                raise Conflict('This operation is already saved. Load its operation receipt.')
            result = checked_money(save())
            receipt = {'operation_id': identifier, 'kind': kind, 'payload_hash': digest,
                       'result': result}
            self.db.execute('INSERT INTO planning_receipts(operation_id,kind,payload_hash,result) VALUES(?,?,?,?)',
                            (identifier, kind, digest, canonical(receipt)))
        return {'result': result, 'receipt': receipt}

    def budget(self, selected_month):
        month(selected_month)
        row = self.db.execute('SELECT * FROM monthly_budgets WHERE month=?', (selected_month,)).fetchone()
        income = row['planned_income_cents'] if row else None
        targets = json.loads(row['category_targets']) if row else {}
        total = sum(targets.values())
        return {'month': selected_month, 'revision': row['revision'] if row else 0,
                'planned_income_cents': income, 'category_targets': targets,
                'target_total_cents': total,
                'planned_capacity_cents': income - total if income is not None else None,
                'capacity_basis': 'planned_income_minus_explicit_category_targets'}

    def save_budget(self, **payload):
        required = {'month', 'expected_revision', 'operation_id', 'planned_income_cents', 'category_targets'}
        if set(payload) - (required | {'copy_from'}) or not required <= set(payload):
            raise ValueError('Provide only the budget save fields.')
        selected = month(payload['month'])
        expected = integer(payload['expected_revision'], 'Expected revision')
        income = payload['planned_income_cents']
        if income is not None:
            integer(income, 'Planned income')
        targets = payload['category_targets']
        if not isinstance(targets, dict) or set(targets) - set(CATEGORIES):
            raise ValueError('Targets must use canonical spending categories.')
        for value in targets.values():
            integer(value, 'Target')
        integer(sum(targets.values()), 'Target total')
        copy = payload.get('copy_from')
        if copy is not None:
            if not isinstance(copy, dict) or set(copy) != {'month', 'revision'}:
                raise ValueError('Copy source requires month and revision.')
            month(copy['month'])
            integer(copy['revision'], 'Copy revision')
            if copy['month'] >= selected:
                raise ValueError('Copy source must be an earlier month.')

        def save():
            current = self.budget(selected)
            if current['revision'] != expected:
                raise Conflict('Budget changed. Load the saved budget before saving.')
            if copy is not None and self.budget(copy['month'])['revision'] != copy['revision']:
                raise Conflict('Copy source changed. Load the source budget again.')
            self.db.execute('''INSERT INTO monthly_budgets VALUES(?,?,?,?)
                ON CONFLICT(month) DO UPDATE SET revision=excluded.revision,
                planned_income_cents=excluded.planned_income_cents,category_targets=excluded.category_targets''',
                (selected, expected + 1, income, canonical(targets)))
            return self.budget(selected)
        return self.mutate('budget', payload, save)

    def groups(self):
        return {'groups': [dict(row, complete=bool(row['complete'])) for row in
                           self.db.execute('SELECT * FROM irregular_plans ORDER BY start_year,id')]}

    def save_group(self, **payload):
        if set(payload) != {'id', 'expected_revision', 'operation_id', 'name', 'start_year',
                            'planned_cents', 'complete'}:
            raise ValueError('Provide only the irregular plan save fields.')
        identifier = payload['id']
        if identifier is not None:
            integer(identifier, 'Group ID', 1)
        expected = integer(payload['expected_revision'], 'Expected revision')
        name = text(payload['name'], 'Group name')
        year = integer(payload['start_year'], 'Start year', 1, 9998)
        amount = integer(payload['planned_cents'], 'Planned amount')
        if type(payload['complete']) is not bool:
            raise ValueError('Complete must be boolean.')

        def save():
            if identifier is None:
                if expected:
                    raise Conflict('New group revision must be zero.')
                if self.db.execute('SELECT 1 FROM irregular_plans WHERE name=?', (name,)).fetchone():
                    raise Conflict('A group with this exact name already exists.')
                saved_id = self.db.execute('''INSERT INTO irregular_plans
                    (name,start_year,planned_cents,complete,revision) VALUES(?,?,?,?,1)''',
                    (name, year, amount, payload['complete'])).lastrowid
            else:
                old = self.db.execute('SELECT * FROM irregular_plans WHERE id=?', (identifier,)).fetchone()
                if old is None or old['revision'] != expected:
                    raise Conflict('Group changed. Load the saved group.')
                if name != old['name']:
                    raise ValueError('Group names cannot be renamed; retained transaction labels stay unchanged.')
                self.db.execute('''UPDATE irregular_plans SET start_year=?,planned_cents=?,complete=?,
                    revision=revision+1 WHERE id=?''', (year, amount, payload['complete'], identifier))
                saved_id = identifier
            return next(group for group in self.groups()['groups'] if group['id'] == saved_id)
        return self.mutate('group', payload, save)

    def reimbursements(self, incoming_transaction_id=None, offset=0, limit=100):
        integer(offset, 'Candidate offset', 0, 1_000_000)
        integer(limit, 'Candidate limit', 1, 100)
        with read_snapshot(self.db):
            return self._reimbursements(incoming_transaction_id, offset, limit)

    def _reimbursements(self, incoming_transaction_id, offset, limit):
        if incoming_transaction_id is not None:
            integer(incoming_transaction_id, 'Incoming transaction ID', 1)
        rows = self.db.execute('''SELECT * FROM reimbursement_sets
            WHERE (? IS NULL OR incoming_transaction_id=?) ORDER BY incoming_transaction_id''',
            (incoming_transaction_id, incoming_transaction_id)).fetchall()
        result = []
        for row in rows:
            saved = dict(row)
            saved['allocations'] = [dict(item) for item in self.db.execute('''SELECT
                expense_transaction_id,amount_cents FROM reimbursement_allocations
                WHERE incoming_transaction_id=? ORDER BY expense_transaction_id''',
                (row['incoming_transaction_id'],))]
            result.append(saved)
        incoming = None
        candidates = []
        linked_originals = []
        if incoming_transaction_id is not None:
            transactions = self.ledger.transactions()
            source = next((row for row in transactions if row['id'] == incoming_transaction_id), None)
            if source is None:
                raise ValueError('Incoming transaction not found.')
            incoming = {key: source[key] for key in ('id', 'date', 'amount_cents', 'kind', 'category',
                                                    'irregular', 'group_name', 'review_version')}
            linked = {item['expense_transaction_id']: item['amount_cents']
                      for saved in result for item in saved['allocations']}
            used = {row[0]: row[1] for row in self.db.execute('''SELECT expense_transaction_id,
                sum(amount_cents) FROM reimbursement_allocations WHERE incoming_transaction_id!=?
                GROUP BY expense_transaction_id''', (incoming_transaction_id,))}
            for target in transactions:
                if target['id'] in linked:
                    linked_originals.append({key: target[key] for key in (
                        'id', 'date', 'description', 'account', 'amount_cents', 'kind', 'transaction_type',
                        'category', 'irregular', 'group_name', 'review_version')} |
                        {'allocated_cents': linked[target['id']],
                         'available_cents': -target['amount_cents'] - used.get(target['id'], 0)})
            if source['amount_cents'] > 0:
                for target in transactions:
                    if (target['kind'] != 'expense' or target['transaction_type'] != 'expense'
                            or target['amount_cents'] >= 0 or target['date'] > source['date']):
                        continue
                    available = -target['amount_cents'] - used.get(target['id'], 0)
                    if available <= 0:
                        continue
                    candidates.append({key: target[key] for key in (
                        'id', 'date', 'description', 'account', 'amount_cents', 'category',
                        'irregular', 'group_name', 'review_version')} | {
                            'available_cents': available,
                            'reason': 'Earlier eligible expense with remaining allocation capacity; not a confirmed match.'})
        return {'reimbursements': result, 'incoming_transaction': incoming, 'linked_originals': linked_originals,
                'candidates': candidates[offset:offset + limit], 'candidate_total': len(candidates),
                'candidate_offset': offset, 'candidate_limit': limit}

    def save_reimbursement(self, **payload):
        return self.mutate('reimbursement', payload, self._prepare_reimbursement(payload))

    def save_reimbursement_in_transaction(self, **payload):
        """Write the reimbursement inside the caller's open `mutate`; no receipt is recorded here."""
        if not self.db.in_transaction:
            raise RuntimeError('save_reimbursement_in_transaction needs an open write transaction.')
        return self._prepare_reimbursement(payload)()

    def _prepare_reimbursement(self, payload):
        if set(payload) != {'incoming_transaction_id', 'expected_review_version', 'expected_revision',
                            'operation_id', 'allocations', 'remainder_kind'}:
            raise ValueError('Provide only the reimbursement save fields.')
        incoming = integer(payload['incoming_transaction_id'], 'Incoming transaction ID', 1)
        expected = integer(payload['expected_revision'], 'Expected revision')
        version = integer(payload['expected_review_version'], 'Review version')
        remainder_kind = payload['remainder_kind']
        if remainder_kind not in ('income', 'expense', 'unreviewed'):
            raise ValueError('Choose the unallocated remainder classification.')
        allocations = payload['allocations']
        if not isinstance(allocations, list) or len(allocations) > 100:
            raise ValueError('Provide at most 100 allocations.')
        seen = set()
        for item in allocations:
            if not isinstance(item, dict) or set(item) != {
                    'expense_transaction_id', 'expected_review_version', 'amount_cents'}:
                raise ValueError('Each allocation requires expense ID, review version and amount.')
            target = integer(item['expense_transaction_id'], 'Expense ID', 1)
            integer(item['expected_review_version'], 'Expense review version')
            integer(item['amount_cents'], 'Allocation amount', 1)
            if target in seen or target == incoming:
                raise ValueError('Allocation expense IDs must be unique and different from incoming.')
            seen.add(target)

        def save():
            rows = {row['id']: row for row in self.ledger.transactions()}
            source = rows.get(incoming)
            if source is None or source['review_version'] != version:
                raise Conflict('Incoming transaction changed. Load saved state.')
            if (source['amount_cents'] <= 0 or source['transaction_type'] not in
                    ('expense', 'income', 'unreviewed')):
                raise ValueError('Incoming must be a positive non-transfer transaction.')
            if self.db.execute('SELECT 1 FROM recurring_charges WHERE transaction_id=?',
                               (incoming,)).fetchone():
                raise ValueError('A recurring charge cannot also be an incoming allocation.')
            old = self.db.execute('SELECT revision FROM reimbursement_sets WHERE incoming_transaction_id=?',
                                  (incoming,)).fetchone()
            if (old['revision'] if old else 0) != expected:
                raise Conflict('Allocations changed. Load saved state.')
            if sum(item['amount_cents'] for item in allocations) > source['amount_cents']:
                raise ValueError('Allocations exceed the incoming amount.')
            for item in allocations:
                target = rows.get(item['expense_transaction_id'])
                if target is None or target['review_version'] != item['expected_review_version']:
                    raise Conflict('Original expense changed. Load saved state.')
                if (target['amount_cents'] >= 0 or target['transaction_type'] != 'expense'
                        or target['kind'] != 'expense'):
                    raise ValueError('Original must be a negative non-transfer expense.')
                used = self.db.execute('''SELECT coalesce(sum(amount_cents),0) FROM reimbursement_allocations
                    WHERE expense_transaction_id=? AND incoming_transaction_id!=?''',
                    (target['id'], incoming)).fetchone()[0]
                if used + item['amount_cents'] > -target['amount_cents']:
                    raise ValueError('Allocation exceeds the original expense remaining amount.')
            self.db.execute('''INSERT INTO reimbursement_sets VALUES(?,?,?)
                ON CONFLICT(incoming_transaction_id) DO UPDATE SET revision=excluded.revision,
                remainder_kind=excluded.remainder_kind''', (incoming, expected + 1, remainder_kind))
            self.db.execute('DELETE FROM reimbursement_allocations WHERE incoming_transaction_id=?', (incoming,))
            self.db.execute('''UPDATE transactions SET kind=?,review_version=review_version+1 WHERE id=?''',
                            (remainder_kind, incoming))
            for item in allocations:
                self.db.execute('INSERT INTO reimbursement_allocations VALUES(?,?,?)',
                                (incoming, item['expense_transaction_id'], item['amount_cents']))
                protect_review(self.db, item['expense_transaction_id'])
            protect_review(self.db, incoming)
            result = self.reimbursements(incoming)['reimbursements'][0]
            result['review_version'] = version + 1
            return result
        return save


def guard_review_edit(db, transaction_id, review):
    if not has_planning(db):
        return
    linked = db.execute('''SELECT 1 FROM reimbursement_allocations
        WHERE incoming_transaction_id=? OR expense_transaction_id=? LIMIT 1''',
        (transaction_id, transaction_id)).fetchone()
    recurring = db.execute('SELECT 1 FROM recurring_charges WHERE transaction_id=?',
                           (transaction_id,)).fetchone()
    if not linked and not recurring:
        return
    old = db.execute('SELECT kind,category,irregular,group_name FROM transactions WHERE id=?',
                     (transaction_id,)).fetchone()
    if old and any(review[key] != old[key] for key in ('kind', 'category', 'irregular', 'group_name')):
        raise Conflict('Resolve reimbursement allocations or unlink the recurring charge before changing this transaction.')
