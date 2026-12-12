"""Versioned SQLite schema migrations for the local ledger."""
import sqlite3


CURRENT_SCHEMA_VERSION = 17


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


def _migrate_transfers(db):
    columns = {row[1] for row in db.execute('PRAGMA table_info(transactions)')}
    if 'transfer_intent' not in columns:
        db.execute('ALTER TABLE transactions ADD COLUMN transfer_intent INTEGER NOT NULL DEFAULT 0 CHECK(transfer_intent IN (0,1))')
    db.execute('''CREATE TABLE IF NOT EXISTS transfer_pairs (
        id INTEGER PRIMARY KEY,
        debit_transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id),
        credit_transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK(debit_transaction_id != credit_transaction_id))''')
    db.execute('''CREATE TABLE IF NOT EXISTS confirmed_transaction_type_rules (
        id INTEGER PRIMARY KEY,
        description TEXT NOT NULL,
        account_scope TEXT NOT NULL DEFAULT '',
        institution_scope TEXT NOT NULL DEFAULT '',
        country_scope TEXT NOT NULL DEFAULT '' CHECK(country_scope IN ('','CA','JP')),
        kind TEXT NOT NULL CHECK(kind IN ('expense','income','transfer','investment','contribution')),
        active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
        revision INTEGER NOT NULL DEFAULT 1,
        match_scope TEXT NOT NULL DEFAULT 'exact' CHECK(match_scope IN ('exact','branches')),
        source_type_scope TEXT NOT NULL DEFAULT '',
        direction_scope TEXT NOT NULL DEFAULT '' CHECK(direction_scope IN ('','outflow','inflow','zero')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(description,account_scope,institution_scope,country_scope,match_scope,
               source_type_scope,direction_scope))''')
    transaction_columns = {row[1] for row in db.execute('PRAGMA table_info(transactions)')}
    for name, declaration in (
        ('type_rule_id', 'INTEGER REFERENCES confirmed_transaction_type_rules(id)'),
        ('type_rule_revision', 'INTEGER NOT NULL DEFAULT 0'),
        ('type_rule_baseline_kind', "TEXT NOT NULL DEFAULT ''"),
    ):
        if name not in transaction_columns:
            db.execute(f'ALTER TABLE transactions ADD COLUMN {name} {declaration}')
    db.execute('''CREATE TRIGGER IF NOT EXISTS transfer_pair_insert_guard
        BEFORE INSERT ON transfer_pairs BEGIN
        SELECT RAISE(ABORT,'Transfer leg is already paired') WHERE
          EXISTS (SELECT 1 FROM transfer_pairs p WHERE
            p.debit_transaction_id IN (NEW.debit_transaction_id,NEW.credit_transaction_id)
            OR p.credit_transaction_id IN (NEW.debit_transaction_id,NEW.credit_transaction_id));
        SELECT RAISE(ABORT,'Invalid transfer pair') WHERE NOT EXISTS (
          SELECT 1 FROM transactions d JOIN transactions c
          ON d.id=NEW.debit_transaction_id AND c.id=NEW.credit_transaction_id
          WHERE d.transfer_intent=1 AND c.transfer_intent=1
          AND d.kind='expense' AND c.kind='expense'
          AND d.amount_cents < 0 AND c.amount_cents > 0
          AND d.amount_cents = -c.amount_cents
          AND d.account_id != c.account_id);
        END''')
    db.execute('''CREATE TRIGGER IF NOT EXISTS transfer_pair_update_guard
        BEFORE UPDATE ON transfer_pairs BEGIN
        SELECT RAISE(ABORT,'Transfer pairs are immutable') ;
        END''')


def _migrate_paypal(db):
    account_columns = {row[1] for row in db.execute('PRAGMA table_info(accounts)')}
    if 'account_type' not in account_columns:
        db.execute("""ALTER TABLE accounts ADD COLUMN account_type TEXT NOT NULL
            DEFAULT 'regular' CHECK(account_type IN ('regular','paypal'))""")
    receipt_columns = {row[1] for row in db.execute('PRAGMA table_info(account_creation_receipts)')}
    if 'account_type' not in receipt_columns:
        db.execute("""ALTER TABLE account_creation_receipts ADD COLUMN account_type TEXT NOT NULL
            DEFAULT 'regular' CHECK(account_type IN ('regular','paypal'))""")
    transaction_columns = {row[1] for row in db.execute('PRAGMA table_info(transactions)')}
    if 'paypal_transfer_intent' not in transaction_columns:
        db.execute('''ALTER TABLE transactions ADD COLUMN paypal_transfer_intent INTEGER
            NOT NULL DEFAULT 0 CHECK(paypal_transfer_intent IN (0,1))''')
    db.execute('''CREATE TABLE IF NOT EXISTS paypal_groups (
        id TEXT PRIMARY KEY,
        account_id INTEGER NOT NULL REFERENCES accounts(id),
        date TEXT NOT NULL, time TEXT NOT NULL, timezone TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('resolved','unresolved')),
        kind TEXT NOT NULL CHECK(kind IN ('purchase','refund','funding','bookkeeping','unresolved')),
        reason TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        amount_cents INTEGER,
        description TEXT NOT NULL DEFAULT '',
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)''')
    db.execute('''CREATE INDEX IF NOT EXISTS paypal_groups_status_date
        ON paypal_groups(status,date,id)''')
    db.execute('''CREATE TRIGGER IF NOT EXISTS accounts_type_immutable
        BEFORE UPDATE OF account_type ON accounts BEGIN
        SELECT RAISE(ABORT,'Account type is immutable'); END''')
    db.execute('''CREATE TABLE IF NOT EXISTS paypal_group_evidence (
        group_id TEXT NOT NULL REFERENCES paypal_groups(id) ON DELETE CASCADE,
        import_id INTEGER NOT NULL REFERENCES imports(id),
        source_row INTEGER NOT NULL,
        PRIMARY KEY(group_id,import_id,source_row))''')
    db.execute('''CREATE TABLE IF NOT EXISTS paypal_events (
        group_id TEXT NOT NULL REFERENCES paypal_groups(id) ON DELETE CASCADE,
        event_key TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('purchase','refund','funding','bookkeeping')),
        amount_cents INTEGER,
        description TEXT NOT NULL DEFAULT '',
        date TEXT NOT NULL,
        transaction_id INTEGER REFERENCES transactions(id),
        settlement_eligible INTEGER NOT NULL DEFAULT 0 CHECK(settlement_eligible IN (0,1)),
        PRIMARY KEY(group_id,event_key))''')
    db.execute('''CREATE TABLE IF NOT EXISTS paypal_funding_matches (
        id INTEGER PRIMARY KEY,
        event_group_id TEXT NOT NULL,
        event_key TEXT NOT NULL,
        transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id),
        day_distance INTEGER NOT NULL CHECK(day_distance BETWEEN 0 AND 7),
        UNIQUE(event_group_id,event_key),
        FOREIGN KEY(event_group_id,event_key) REFERENCES paypal_events(group_id,event_key)
    )''')
    db.execute('''CREATE TABLE IF NOT EXISTS paypal_group_problems (
        group_id TEXT PRIMARY KEY REFERENCES paypal_groups(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL DEFAULT 1,
        reason TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)''')
    _migrate_paypal_transfer_type(db)


def _migrate_paypal_transfer_type(db):
    """Allow confirmed transaction-type rules to remember bank PayPal transfers."""
    db.execute('''CREATE TABLE confirmed_transaction_type_rules_next (
        id INTEGER PRIMARY KEY,
        description TEXT NOT NULL,
        account_scope TEXT NOT NULL DEFAULT '',
        institution_scope TEXT NOT NULL DEFAULT '',
        country_scope TEXT NOT NULL DEFAULT '' CHECK(country_scope IN ('','CA','JP')),
        kind TEXT NOT NULL CHECK(kind IN (
            'expense','income','transfer','paypal_transfer','investment','contribution')),
        active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
        revision INTEGER NOT NULL DEFAULT 1,
        match_scope TEXT NOT NULL DEFAULT 'exact' CHECK(match_scope IN ('exact','branches')),
        source_type_scope TEXT NOT NULL DEFAULT '',
        direction_scope TEXT NOT NULL DEFAULT '' CHECK(direction_scope IN ('','outflow','inflow','zero')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(description,account_scope,institution_scope,country_scope,match_scope,
               source_type_scope,direction_scope))''')
    db.execute('''INSERT INTO confirmed_transaction_type_rules_next
        (id,description,account_scope,institution_scope,country_scope,kind,active,revision,
         match_scope,source_type_scope,direction_scope,created_at)
        SELECT id,description,account_scope,institution_scope,country_scope,kind,active,revision,
               match_scope,source_type_scope,direction_scope,created_at
        FROM confirmed_transaction_type_rules''')
    db.execute('DROP TABLE confirmed_transaction_type_rules')
    db.execute('ALTER TABLE confirmed_transaction_type_rules_next '
               'RENAME TO confirmed_transaction_type_rules')


_ISO_DATE = "'[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'"


def _migrate_import_ranges(db):
    """Store the date range each import covers; older imports get an inferred one."""
    db.execute(f'''CREATE TABLE IF NOT EXISTS import_ranges (
        import_id INTEGER PRIMARY KEY REFERENCES imports(id),
        covered_from TEXT NOT NULL CHECK(covered_from GLOB {_ISO_DATE}),
        covered_to TEXT NOT NULL CHECK(covered_to GLOB {_ISO_DATE}),
        inferred INTEGER NOT NULL DEFAULT 0 CHECK(inferred IN (0,1)),
        CHECK(covered_from <= covered_to))''')
    db.execute('''INSERT OR IGNORE INTO import_ranges(import_id, covered_from, covered_to, inferred)
        SELECT import_id, min(row_date), max(row_date), 1 FROM (
            SELECT import_id, date AS row_date FROM transactions
            UNION ALL SELECT import_id, source_date FROM currency_sources)
        GROUP BY import_id''')
    _validate_foreign_keys(db)


def _migrate_coverage_edits(db):
    """Revisions for declared ranges, account stop dates and edit receipts."""
    if 'revision' not in {row[1] for row in db.execute('PRAGMA table_info(import_ranges)')}:
        db.execute('ALTER TABLE import_ranges ADD COLUMN revision INTEGER NOT NULL DEFAULT 1')
    db.execute(f'''CREATE TABLE IF NOT EXISTS account_closures (
        account_id INTEGER PRIMARY KEY REFERENCES accounts(id),
        closed_on TEXT NOT NULL CHECK(closed_on GLOB {_ISO_DATE}),
        revision INTEGER NOT NULL DEFAULT 1)''')
    db.execute('''CREATE TABLE IF NOT EXISTS coverage_receipts (
        sequence INTEGER PRIMARY KEY,
        operation_id TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL CHECK(kind IN ('range','close')),
        payload TEXT NOT NULL,
        result TEXT NOT NULL)''')
    _validate_foreign_keys(db)


def _validate_foreign_keys(db):
    violations = db.execute('PRAGMA foreign_key_check').fetchall()
    if violations:
        raise sqlite3.DatabaseError('PayPal transfer type-rule migration broke references.')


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

    if version == 7:
        _apply(db, (), 8, _migrate_transfers)
        version = 8

    if version == 8:
        foreign_keys = db.execute('PRAGMA foreign_keys').fetchone()[0]
        if foreign_keys:
            db.execute('PRAGMA foreign_keys=OFF')
        try:
            _apply(db, (), 9,
                   lambda conn: (_migrate_paypal(conn), _validate_foreign_keys(conn)))
        finally:
            if foreign_keys:
                db.execute('PRAGMA foreign_keys=ON')
        version = 9

    if version == 9:
        from money.planning import migrate_planning
        _apply(db, (), 10, migrate_planning)
        version = 10

    if version == 10:
        from money.recurring import migrate_recurring_history
        _apply(db, (), 11, migrate_recurring_history)
        version = 11

    if version == 11:
        from money.rule_lifecycle import migrate as migrate_rule_lifecycle
        foreign_keys = db.execute('PRAGMA foreign_keys').fetchone()[0]
        if foreign_keys:
            db.execute('PRAGMA foreign_keys=OFF')
        try:
            _apply(db, (), 12, lambda conn: (
                migrate_rule_lifecycle(conn), _validate_foreign_keys(conn)))
        finally:
            if foreign_keys:
                db.execute('PRAGMA foreign_keys=ON')
        version = 12

    if version == 12:
        from money.paypal_reprocessing import migrate as migrate_paypal_reprocessing
        _apply(db, (), 13, migrate_paypal_reprocessing)
        version = 13

    if version == 13:
        from money.currency_storage import migrate as migrate_currency
        _apply(db, (), 14, lambda conn: (
            migrate_currency(conn), _validate_foreign_keys(conn)))
        version = 14

    if version == 14:
        from money.currency_storage import migrate_holidays
        _apply(db, (), 15, migrate_holidays)
        version = 15

    if version == 15:
        _apply(db, (), 16, _migrate_import_ranges)
        version = 16

    if version == 16:
        _apply(db, (), 17, _migrate_coverage_edits)
        version = 17

    if version != CURRENT_SCHEMA_VERSION:
        raise sqlite3.DatabaseError('Database schema migration did not reach the current version.')
