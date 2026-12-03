"""Rule retirement preserves references while allowing later independent learning."""
import hashlib

from money.planning import Conflict, canonical, operation_id


def migrate(db):
    definitions = {
        'confirmed_category_rules': '''
            id INTEGER PRIMARY KEY, source TEXT NOT NULL CHECK(source IN ('ledger','samples')),
            source_hash TEXT NOT NULL DEFAULT '',
            core TEXT NOT NULL, account_scope TEXT NOT NULL DEFAULT '',
            institution_scope TEXT NOT NULL DEFAULT '', country_scope TEXT NOT NULL DEFAULT '',
            direction_scope TEXT NOT NULL DEFAULT '', source_type_scope TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
            active INTEGER NOT NULL DEFAULT 1, matching_version TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            match_scope TEXT NOT NULL DEFAULT 'exact' CHECK(match_scope IN ('exact','branches')),
            deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1)),
            CHECK(deleted=0 OR active=0)''',
        'confirmed_transaction_type_rules': '''
            id INTEGER PRIMARY KEY, description TEXT NOT NULL,
            account_scope TEXT NOT NULL DEFAULT '', institution_scope TEXT NOT NULL DEFAULT '',
            country_scope TEXT NOT NULL DEFAULT '' CHECK(country_scope IN ('','CA','JP')),
            kind TEXT NOT NULL CHECK(kind IN (
                'expense','income','transfer','paypal_transfer','investment','contribution')),
            active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
            revision INTEGER NOT NULL DEFAULT 1,
            match_scope TEXT NOT NULL DEFAULT 'exact' CHECK(match_scope IN ('exact','branches')),
            source_type_scope TEXT NOT NULL DEFAULT '',
            direction_scope TEXT NOT NULL DEFAULT '' CHECK(direction_scope IN ('','outflow','inflow','zero')),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1)),
            CHECK(deleted=0 OR active=0)''',
    }
    scopes = {
        'confirmed_category_rules': (
            'source,source_hash,core,account_scope,institution_scope,country_scope,'
            'direction_scope,source_type_scope,category'),
        'confirmed_transaction_type_rules': (
            'description,account_scope,institution_scope,country_scope,match_scope,'
            'source_type_scope,direction_scope'),
    }
    for table, definition in definitions.items():
        columns = ','.join(row[1] for row in db.execute(f'PRAGMA table_info({table})'))
        db.execute(f'CREATE TABLE {table}_next ({definition})')
        db.execute(f'INSERT INTO {table}_next ({columns}) SELECT {columns} FROM {table}')
        db.execute(f'DROP TABLE {table}')
        db.execute(f'ALTER TABLE {table}_next RENAME TO {table}')
        db.execute(f'''CREATE UNIQUE INDEX {table}_live_scope
            ON {table}({scopes[table]}) WHERE deleted=0''')
        db.execute(f'''CREATE TRIGGER {table}_retired_immutable
            BEFORE UPDATE ON {table} WHEN OLD.deleted=1
            BEGIN SELECT RAISE(ABORT,'Deleted rules are immutable'); END''')


def prepare_operation(db, kind, payload):
    identifier = operation_id(payload.get('operation_id'))
    if db.execute('SELECT 1 FROM planning_receipts WHERE operation_id=?',
                  (identifier,)).fetchone():
        raise Conflict('Rule operation already exists. Check its exact saved receipt.')
    return {'operation_id': identifier, 'kind': kind,
            'payload_hash': hashlib.sha256(canonical(payload).encode()).hexdigest()}


def save_operation(db, operation, result):
    receipt = dict(operation, result=result)
    db.execute('INSERT INTO planning_receipts(operation_id,kind,payload_hash,result) VALUES(?,?,?,?)',
               (receipt['operation_id'], receipt['kind'], receipt['payload_hash'], canonical(receipt)))
    return dict(result, receipt=receipt)
