"""Versioned SQLite schema migrations for the local ledger."""
import sqlite3


CURRENT_SCHEMA_VERSION = 7


_FOUNDATION_TABLES = (
    '''CREATE TABLE IF NOT EXISTS imports (
        id INTEGER PRIMARY KEY, digest TEXT UNIQUE NOT NULL,
        account TEXT NOT NULL, source TEXT NOT NULL, mapping TEXT NOT NULL)''',
    '''CREATE TABLE IF NOT EXISTS import_coverage (
        import_id INTEGER PRIMARY KEY REFERENCES imports(id),
        omitted_by_month TEXT)''',
    '''CREATE TABLE IF NOT EXISTS transactions (
        id INTEGER PRIMARY KEY, import_id INTEGER NOT NULL REFERENCES imports(id),
        source_row INTEGER NOT NULL, account TEXT NOT NULL, date TEXT NOT NULL,
        description TEXT NOT NULL, amount_cents INTEGER NOT NULL,
        category TEXT NOT NULL DEFAULT 'Uncategorized',
        kind TEXT NOT NULL DEFAULT 'unreviewed',
        irregular INTEGER NOT NULL DEFAULT 0, group_name TEXT NOT NULL DEFAULT '')''',
)


_CATEGORIZATION_TABLES = (
    '''CREATE TABLE IF NOT EXISTS user_merchants (
        id INTEGER PRIMARY KEY,
        canonical_name TEXT NOT NULL,
        country TEXT NOT NULL DEFAULT '' CHECK(country IN ('', 'CA', 'JP')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)''',
    '''CREATE TABLE IF NOT EXISTS merchant_rules (
        id INTEGER PRIMARY KEY,
        match_kind TEXT NOT NULL CHECK(match_kind IN ('exact_description', 'merchant')),
        match_value TEXT NOT NULL,
        account_scope TEXT NOT NULL DEFAULT '',
        institution_scope TEXT NOT NULL DEFAULT '',
        merchant_source TEXT NOT NULL DEFAULT '' CHECK(merchant_source IN ('', 'public', 'user')),
        merchant_id TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        always_review INTEGER NOT NULL DEFAULT 0 CHECK(always_review IN (0, 1)),
        normalization_version TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)''',
    '''CREATE UNIQUE INDEX IF NOT EXISTS merchant_rules_scope
       ON merchant_rules(match_kind, match_value, account_scope, institution_scope)''',
    '''CREATE TABLE IF NOT EXISTS classification_decisions (
        transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK(status IN ('pending', 'review', 'accepted')),
        merchant_source TEXT NOT NULL DEFAULT '' CHECK(merchant_source IN ('', 'public', 'user')),
        merchant_id TEXT NOT NULL DEFAULT '',
        merchant_name TEXT NOT NULL DEFAULT '',
        merchant_confidence REAL CHECK(merchant_confidence IS NULL OR merchant_confidence BETWEEN 0 AND 1),
        merchant_provenance TEXT NOT NULL DEFAULT '{}',
        category TEXT NOT NULL DEFAULT 'Uncategorized',
        category_confidence REAL CHECK(category_confidence IS NULL OR category_confidence BETWEEN 0 AND 1),
        category_provenance TEXT NOT NULL DEFAULT '{}',
        normalization_version TEXT NOT NULL,
        rules_version TEXT NOT NULL,
        merchant_index_version TEXT NOT NULL DEFAULT '',
        merchant_prompt_version TEXT NOT NULL DEFAULT '',
        category_prompt_version TEXT NOT NULL DEFAULT '',
        model_version TEXT NOT NULL DEFAULT '',
        category_set_version TEXT NOT NULL,
        cache_key TEXT NOT NULL DEFAULT '',
        manual_override INTEGER NOT NULL DEFAULT 0 CHECK(manual_override IN (0, 1)),
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)''',
)

_RULE_TABLES = (
    '''CREATE TABLE IF NOT EXISTS exact_description_mappings (
        id INTEGER PRIMARY KEY,
        normalized_description TEXT NOT NULL,
        normalization_version TEXT NOT NULL,
        account_scope TEXT NOT NULL DEFAULT '',
        institution_scope TEXT NOT NULL DEFAULT '',
        merchant_source TEXT NOT NULL DEFAULT '',
        merchant_id TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        always_review INTEGER NOT NULL DEFAULT 0 CHECK(always_review IN (0,1)),
        UNIQUE(normalized_description, normalization_version, account_scope, institution_scope))''',
    '''CREATE TABLE IF NOT EXISTS merchant_scope_rules (
        id INTEGER PRIMARY KEY,
        merchant_source TEXT NOT NULL CHECK(merchant_source IN ('public','user')),
        merchant_id TEXT NOT NULL,
        account_scope TEXT NOT NULL DEFAULT '',
        institution_scope TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        always_review INTEGER NOT NULL DEFAULT 0 CHECK(always_review IN (0,1)),
        UNIQUE(merchant_source, merchant_id, account_scope, institution_scope))''',
)


_REQUIRED_FOUNDATION_COLUMNS = {
    'imports': {'id', 'digest', 'account', 'source', 'mapping'},
    'import_coverage': {'import_id', 'omitted_by_month'},
    'transactions': {
        'id', 'import_id', 'source_row', 'account', 'date', 'description',
        'amount_cents', 'category', 'kind', 'irregular', 'group_name',
    },
}


def _application_tables(db):
    return {
        row[0] for row in db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
        )
    }


def _validate_foundation(db):
    for table, required in _REQUIRED_FOUNDATION_COLUMNS.items():
        columns = {row[1] for row in db.execute(f'PRAGMA table_info({table})')}
        missing = required - columns
        if missing:
            raise sqlite3.DatabaseError(
                f'Cannot migrate database: {table} is missing columns {sorted(missing)}.'
            )


def _apply(db, statements, version, validate=None):
    db.execute('BEGIN IMMEDIATE')
    try:
        for statement in statements:
            db.execute(statement)
        if validate:
            validate(db)
        db.execute(f'PRAGMA user_version = {version}')
    except Exception:
        db.rollback()
        raise
    else:
        db.commit()


def _migrate_legacy_rules(db):
    """Copy resolvable v2 rules inside the schema migration transaction."""
    from money.merchant_rules import primary_description
    from money.normalization import NORMALIZATION_VERSION

    columns = [column[1] for column in db.execute('PRAGMA table_info(merchant_rules)')]
    legacy = [dict(zip(columns, row))
              for row in db.execute('SELECT * FROM merchant_rules').fetchall()]
    for rule in legacy:
        if rule['match_kind'] == 'exact_description':
            if rule['normalization_version'] != NORMALIZATION_VERSION:
                continue
            key = primary_description(rule['match_value'])
            if not key:
                continue
            source, merchant_id = rule['merchant_source'], rule['merchant_id']
            if source or merchant_id:
                if source not in ('public', 'user') or not merchant_id:
                    continue
                if source == 'user':
                    try:
                        valid_identity = merchant_id.isdecimal() and db.execute(
                            'SELECT 1 FROM user_merchants WHERE id=?',
                            (int(merchant_id),)).fetchone()
                    except (AttributeError, TypeError, ValueError):
                        valid_identity = None
                    if not valid_identity:
                        continue
            db.execute('''INSERT OR IGNORE INTO exact_description_mappings
              (normalized_description,normalization_version,account_scope,institution_scope,
               merchant_source,merchant_id,category,always_review)
              VALUES(?,?,?,?,?,?,?,?)''',
              (key, NORMALIZATION_VERSION, rule['account_scope'], rule['institution_scope'],
               source, merchant_id, rule['category'], rule['always_review']))
        elif (rule['match_kind'] == 'merchant'
              and rule['merchant_source'] in ('public', 'user')
              and rule['merchant_id']):
            if rule['merchant_source'] == 'user':
                try:
                    found = db.execute('SELECT 1 FROM user_merchants WHERE id=?',
                                       (int(rule['merchant_id']),)).fetchone()
                except (TypeError, ValueError):
                    found = None
                if not found:
                    continue
            db.execute('''INSERT OR IGNORE INTO merchant_scope_rules
              (merchant_source,merchant_id,account_scope,institution_scope,category,always_review)
              VALUES(?,?,?,?,?,?)''',
              (rule['merchant_source'], rule['merchant_id'], rule['account_scope'],
               rule['institution_scope'], rule['category'], rule['always_review']))


def _migrate_categorization_jobs(db):
    columns = {row[1] for row in db.execute('PRAGMA table_info(transactions)')}
    if 'review_version' not in columns:
        db.execute("ALTER TABLE transactions ADD COLUMN review_version INTEGER NOT NULL DEFAULT 0")
    db.execute('''CREATE TABLE IF NOT EXISTS categorization_proposals (
        id INTEGER PRIMARY KEY, source TEXT NOT NULL CHECK(source IN ('ledger','samples')),
        group_key TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
        evidence TEXT NOT NULL, decision TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'proposed'
          CHECK(status IN ('proposed','approved','skipped','stale')),
        baseline TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(source,group_key))''')
    db.execute('''CREATE TABLE IF NOT EXISTS categorization_cache (
        cache_key TEXT PRIMARY KEY, decision TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)''')
    db.execute('''CREATE TABLE IF NOT EXISTS categorization_jobs (
        id TEXT PRIMARY KEY, source TEXT NOT NULL, status TEXT NOT NULL,
        total INTEGER NOT NULL, completed INTEGER NOT NULL DEFAULT 0,
        proposed INTEGER NOT NULL DEFAULT 0, exceptions INTEGER NOT NULL DEFAULT 0,
        skipped INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '')''')
    db.execute('''CREATE TABLE IF NOT EXISTS sample_category_decisions (
        evidence_id TEXT PRIMARY KEY, source_hash TEXT NOT NULL,
        category TEXT NOT NULL, judgment TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)''')


def _migrate_confirmed_categories(db):
    db.execute('''CREATE TABLE IF NOT EXISTS confirmed_category_rules (
        id INTEGER PRIMARY KEY, source TEXT NOT NULL CHECK(source IN ('ledger','samples')),
        source_hash TEXT NOT NULL DEFAULT '',
        core TEXT NOT NULL, account_scope TEXT NOT NULL DEFAULT '',
        institution_scope TEXT NOT NULL DEFAULT '', country_scope TEXT NOT NULL DEFAULT '',
        direction_scope TEXT NOT NULL DEFAULT '', source_type_scope TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1,
        matching_version TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
         UNIQUE(source,source_hash,core,account_scope,institution_scope,country_scope,direction_scope,source_type_scope,category))''')
    columns = {row[1] for row in db.execute('PRAGMA table_info(confirmed_category_rules)')}
    if 'match_scope' not in columns:
        db.execute("""ALTER TABLE confirmed_category_rules ADD COLUMN match_scope TEXT
            NOT NULL DEFAULT 'exact' CHECK(match_scope IN ('exact','branches'))""")
    db.execute('''CREATE TABLE IF NOT EXISTS confirmed_merchant_aliases (
        id INTEGER PRIMARY KEY, source TEXT NOT NULL CHECK(source IN ('ledger','samples')),
        rule_id INTEGER NOT NULL REFERENCES confirmed_category_rules(id),
        description TEXT NOT NULL, core TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)''')


def _validate_accounts(db):
    if db.execute('PRAGMA foreign_key_check').fetchone():
        raise sqlite3.IntegrityError('Account migration found foreign key violations.')
    if db.execute('''SELECT 1 FROM imports i LEFT JOIN accounts a ON a.id=i.account_id
        WHERE a.id IS NULL OR a.name COLLATE BINARY != i.account LIMIT 1''').fetchone():
        raise sqlite3.IntegrityError('Import account association is invalid.')
    if db.execute('''SELECT 1 FROM transactions t
        LEFT JOIN accounts a ON a.id=t.account_id LEFT JOIN imports i ON i.id=t.import_id
        WHERE a.id IS NULL OR i.id IS NULL OR a.name COLLATE BINARY != t.account
          OR t.account_id != i.account_id OR t.account COLLATE BINARY != i.account
        LIMIT 1''').fetchone():
        raise sqlite3.IntegrityError('Transaction and import accounts disagree.')


def _migrate_accounts(db):
    db.execute('''CREATE TABLE IF NOT EXISTS accounts (
        id INTEGER PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
        name TEXT COLLATE BINARY NOT NULL UNIQUE)''')
    db.execute('''CREATE TABLE IF NOT EXISTS account_creation_receipts (
        sequence INTEGER PRIMARY KEY,
        operation_id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        account_id INTEGER NOT NULL REFERENCES accounts(id),
        status TEXT NOT NULL CHECK(status IN ('created','exists')))''')
    for table in ('imports', 'transactions'):
        columns = {row[1] for row in db.execute(f'PRAGMA table_info({table})')}
        if 'account_id' not in columns:
            db.execute(f'ALTER TABLE {table} ADD COLUMN account_id INTEGER REFERENCES accounts(id)')
        db.execute(f'INSERT OR IGNORE INTO accounts(name) SELECT DISTINCT account FROM {table}')
    for table in ('merchant_rules', 'exact_description_mappings', 'merchant_scope_rules',
                  'confirmed_category_rules'):
        condition = "account_scope != ''"
        if table == 'confirmed_category_rules':
            condition += " AND source='ledger'"
        db.execute(f'''INSERT OR IGNORE INTO accounts(name)
            SELECT DISTINCT account_scope FROM {table} WHERE {condition}''')
    for table in ('imports', 'transactions'):
        db.execute(f'''UPDATE {table} SET account_id=(
            SELECT id FROM accounts WHERE name COLLATE BINARY={table}.account)
            WHERE account_id IS NULL''')
        db.execute(f'CREATE INDEX IF NOT EXISTS {table}_account_id ON {table}(account_id)')
    _validate_accounts(db)
    db.execute('''CREATE TRIGGER IF NOT EXISTS accounts_identity_immutable
        BEFORE UPDATE OF id,name ON accounts BEGIN
        SELECT RAISE(ABORT,'Account identities are immutable'); END''')
    db.execute('''CREATE TRIGGER IF NOT EXISTS imports_account_insert_guard
        BEFORE INSERT ON imports WHEN NEW.account_id IS NOT NULL BEGIN
        SELECT RAISE(ABORT,'Invalid import account') WHERE NOT EXISTS (
            SELECT 1 FROM accounts WHERE id=NEW.account_id AND name COLLATE BINARY=NEW.account);
        END''')
    db.execute('''CREATE TRIGGER IF NOT EXISTS imports_account_legacy_insert
        AFTER INSERT ON imports WHEN NEW.account_id IS NULL BEGIN
        INSERT OR IGNORE INTO accounts(name) VALUES(NEW.account);
        UPDATE imports SET account_id=(SELECT id FROM accounts
            WHERE name COLLATE BINARY=NEW.account) WHERE id=NEW.id;
        END''')
    db.execute('''CREATE TRIGGER IF NOT EXISTS imports_account_update_guard
        BEFORE UPDATE OF account,account_id ON imports BEGIN
        SELECT RAISE(ABORT,'Invalid import account') WHERE NEW.account_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM accounts WHERE id=NEW.account_id AND name COLLATE BINARY=NEW.account);
        SELECT RAISE(ABORT,'Transaction and import accounts disagree') WHERE EXISTS (
            SELECT 1 FROM transactions WHERE import_id=OLD.id
            AND (account_id != NEW.account_id OR account COLLATE BINARY != NEW.account));
        END''')
    db.execute('''CREATE TRIGGER IF NOT EXISTS transactions_account_insert_guard
        BEFORE INSERT ON transactions BEGIN
        SELECT RAISE(ABORT,'Transaction and import accounts disagree') WHERE NOT EXISTS (
            SELECT 1 FROM imports WHERE id=NEW.import_id AND account COLLATE BINARY=NEW.account
            AND (NEW.account_id IS NULL OR account_id=NEW.account_id));
        END''')
    db.execute('''CREATE TRIGGER IF NOT EXISTS transactions_account_legacy_insert
        AFTER INSERT ON transactions WHEN NEW.account_id IS NULL BEGIN
        UPDATE transactions SET account_id=(SELECT account_id FROM imports WHERE id=NEW.import_id)
            WHERE id=NEW.id;
        END''')
    db.execute('''CREATE TRIGGER IF NOT EXISTS transactions_account_update_guard
        BEFORE UPDATE OF import_id,account,account_id ON transactions BEGIN
        SELECT RAISE(ABORT,'Transaction and import accounts disagree')
        WHERE NEW.account_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM imports WHERE id=NEW.import_id AND account_id=NEW.account_id
            AND account COLLATE BINARY=NEW.account);
        END''')


def migrate(db):
    """Upgrade an empty or legacy ledger in ordered, atomic steps."""
    version = db.execute('PRAGMA user_version').fetchone()[0]
    if version > CURRENT_SCHEMA_VERSION:
        raise sqlite3.DatabaseError(
            f'Database schema {version} is newer than supported schema {CURRENT_SCHEMA_VERSION}.'
        )

    if version == 0:
        tables = _application_tables(db)
        if tables and not {'imports', 'transactions'}.issubset(tables):
            raise sqlite3.DatabaseError('Cannot migrate an unrecognized unversioned database.')
        _apply(db, _FOUNDATION_TABLES, 1, _validate_foundation)
        version = 1

    if version == 1:
        _validate_foundation(db)
        _apply(db, _CATEGORIZATION_TABLES, 2)
        version = 2

    if version == 2:
        # Table creation, legacy copy, and version bump must commit or roll back together.
        _apply(db, _RULE_TABLES, 3, _migrate_legacy_rules)
        version = 3

    if version == 3:
        _apply(db, (), 4, _migrate_categorization_jobs)
        version = 4

    if version == 4:
        _apply(db, (), 5, _migrate_confirmed_categories)
        version = 5

    if version == 5:
        _apply(db, (), 6, _migrate_confirmed_categories)
        version = 6

    if version == 6:
        _apply(db, (), 7, _migrate_accounts)
        version = 7

    if version != CURRENT_SCHEMA_VERSION:
        raise sqlite3.DatabaseError('Database schema migration did not reach the current version.')
