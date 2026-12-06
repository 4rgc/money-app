"""Persistent account identities and exact-operation creation receipts."""
import re


MAX_CREATION_RECEIPTS = 1000


class AccountConflict(ValueError):
    """An operation token was already used for a different request."""


def validate_name(name):
    if not isinstance(name, str) or not name.strip() or len(name) > 100:
        raise ValueError('Enter an account name (up to 100 characters).')
    return name.strip()


def validate_operation_id(operation_id):
    if not isinstance(operation_id, str) or not re.fullmatch(r'[0-9a-f]{32}', operation_id):
        raise ValueError('Account operation ID must be 32 lowercase hexadecimal characters.')
    return operation_id


def get(db, account_id):
    if type(account_id) is not int or not 1 <= account_id <= 2**53 - 1:
        raise ValueError('Account ID must be a positive safe integer.')
    row = db.execute('SELECT id,name,account_type FROM accounts WHERE id=?', (account_id,)).fetchone()
    if row is None:
        raise ValueError('Account not found.')
    return dict(row)


def by_name(db, name):
    row = db.execute('SELECT id,name,account_type FROM accounts WHERE name=? COLLATE BINARY', (name,)).fetchone()
    return dict(row) if row else None


def destination(db, name=None, account_id=None):
    if account_id is not None:
        account = get(db, account_id)
        if name is not None and name != account['name']:
            raise ValueError('Account ID and name do not match.')
        return account
    if isinstance(name, str):
        existing = by_name(db, name)
        if existing:
            return existing
    name = validate_name(name)
    return by_name(db, name) or {'id': None, 'name': name}


def resolve_or_create(db, name):
    account = by_name(db, name)
    if account is None:
        db.execute('INSERT INTO accounts(name) VALUES(?)', (validate_name(name),))
        account = by_name(db, name.strip())
    return account


def list_accounts(db):
    return {'accounts': [dict(row) for row in db.execute(
        'SELECT id,name,account_type FROM accounts ORDER BY name COLLATE BINARY,id')]}


def creation(db, operation_id):
    validate_operation_id(operation_id)
    row = db.execute('''SELECT account_id FROM account_creation_receipts
        WHERE operation_id=? AND status='created' ''', (operation_id,)).fetchone()
    return {'operation_id': operation_id, 'account': get(db, row[0]) if row else None}


def create(db, name, operation_id, account_type='regular'):
    name = validate_name(name)
    validate_operation_id(operation_id)
    if account_type not in ('regular', 'paypal'):
        raise ValueError('Account type must be regular or paypal.')
    with db:
        db.execute('BEGIN IMMEDIATE')
        receipt = db.execute('''SELECT name,account_id,status,account_type FROM account_creation_receipts
            WHERE operation_id=?''', (operation_id,)).fetchone()
        if receipt:
            if receipt['name'] != name or receipt['account_type'] != account_type:
                raise AccountConflict('Account operation ID was already used for a different request.')
            account = get(db, receipt['account_id'])
            status = receipt['status']
        else:
            account = by_name(db, name)
            if account and account['account_type'] != account_type:
                raise AccountConflict('An account with this name already exists with a different type.')
            status = 'exists' if account else 'created'
            if not account:
                db.execute('INSERT INTO accounts(name,account_type) VALUES(?,?)',
                           (name, account_type))
                account = by_name(db, name)
            db.execute('''INSERT INTO account_creation_receipts
                (operation_id,name,account_id,status,account_type) VALUES(?,?,?,?,?)''',
                (operation_id, name, account['id'], status, account_type))
            db.execute('''DELETE FROM account_creation_receipts WHERE sequence NOT IN (
                SELECT sequence FROM account_creation_receipts ORDER BY sequence DESC LIMIT ?)''',
                (MAX_CREATION_RECEIPTS,))
    return {'status': status, 'account': account,
            'operation_id': operation_id if status == 'created' else None}
