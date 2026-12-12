"""Native payment evidence remains separate from the existing CAD ledger."""


TABLES = (
    'currency_sources', 'fx_rate_batches', 'fx_rate_observations',
    'account_fx_rules', 'account_fx_rule_versions', 'paypal_native_events',
    'paypal_native_event_evidence', 'paypal_currency_matches',
)

_PRECISION = """((currency='JPY' AND precision=0)
    OR (currency IN ('CAD','USD','EUR','GBP') AND precision=2))"""
_MONEY = "typeof(amount_minor)='integer' AND amount_minor BETWEEN -9007199254740991 AND 9007199254740991"


def legacy_cad_exclusions(db):
    return {row[0] for row in db.execute('''SELECT s.transaction_id FROM currency_sources s
        JOIN transactions t ON t.id=s.transaction_id
        WHERE (s.currency!='CAD' AND t.cad_basis IS NULL) OR t.cad_basis='unavailable'
        UNION SELECT s.transaction_id FROM paypal_currency_matches m
        JOIN currency_sources s ON s.id=m.outgoing_source_id
        WHERE s.transaction_id IS NOT NULL''')}


def migrate(db):
    statements = (
        f'''CREATE TABLE IF NOT EXISTS currency_sources (
            id INTEGER PRIMARY KEY,
            account_id INTEGER NOT NULL REFERENCES accounts(id),
            import_id INTEGER NOT NULL REFERENCES imports(id),
            source_row INTEGER NOT NULL CHECK(source_row>=2),
            currency TEXT NOT NULL, precision INTEGER NOT NULL CHECK({_PRECISION}),
            amount_minor INTEGER NOT NULL CHECK({_MONEY}),
            source_date TEXT NOT NULL, source_time TEXT, source_timezone TEXT,
            timestamp_utc TEXT,
            transaction_id INTEGER UNIQUE REFERENCES transactions(id),
            revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
            UNIQUE(import_id,source_row))''',
        '''CREATE INDEX IF NOT EXISTS currency_sources_account_date
            ON currency_sources(account_id,source_date,id)''',
        '''CREATE TABLE IF NOT EXISTS fx_rate_batches (
            id TEXT PRIMARY KEY CHECK(length(id)=64),
            provider TEXT NOT NULL CHECK(provider='bank-of-canada'),
            retrieved_at TEXT NOT NULL,
            content_sha256 TEXT NOT NULL CHECK(length(content_sha256)=64))''',
        '''CREATE TABLE IF NOT EXISTS fx_rate_observations (
            id INTEGER PRIMARY KEY,
            batch_id TEXT NOT NULL REFERENCES fx_rate_batches(id),
            series TEXT NOT NULL,
            base_currency TEXT NOT NULL CHECK(base_currency IN ('CAD','USD','EUR','JPY','GBP')),
            quote_currency TEXT NOT NULL CHECK(quote_currency IN ('CAD','USD','EUR','JPY','GBP')),
            rate_date TEXT NOT NULL,
            rate_decimal TEXT NOT NULL CHECK(length(rate_decimal) BETWEEN 1 AND 64),
            CHECK(base_currency!=quote_currency),
            UNIQUE(batch_id,series,rate_date))''',
        '''CREATE INDEX IF NOT EXISTS fx_rates_lookup
            ON fx_rate_observations(base_currency,quote_currency,rate_date,id)''',
        '''CREATE TABLE IF NOT EXISTS account_fx_rules (
            id INTEGER PRIMARY KEY,
            account_id INTEGER NOT NULL REFERENCES accounts(id))''',
        '''CREATE INDEX IF NOT EXISTS account_fx_rules_account ON account_fx_rules(account_id,id)''',
        '''CREATE TABLE IF NOT EXISTS account_fx_rule_versions (
            rule_id INTEGER NOT NULL REFERENCES account_fx_rules(id),
            revision INTEGER NOT NULL CHECK(revision>=1),
            effective_from TEXT NOT NULL, effective_to TEXT,
            billing_currency TEXT NOT NULL CHECK(billing_currency IN ('CAD','USD','EUR','JPY','GBP')),
            provider TEXT NOT NULL DEFAULT 'bank-of-canada' CHECK(provider='bank-of-canada'),
            rate_date_policy TEXT NOT NULL DEFAULT 'purchase_date_preceding_business_day'
                CHECK(rate_date_policy='purchase_date_preceding_business_day'),
            fee_numerator INTEGER NOT NULL DEFAULT 0
                CHECK(typeof(fee_numerator)='integer' AND fee_numerator BETWEEN 0 AND 9007199254740991),
            fee_denominator INTEGER NOT NULL DEFAULT 10000
                CHECK(typeof(fee_denominator)='integer' AND fee_denominator BETWEEN 1 AND 9007199254740991),
            rounding TEXT NOT NULL DEFAULT 'half_up' CHECK(rounding IN ('half_up','half_even','down')),
            enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CHECK(effective_to IS NULL OR effective_to>=effective_from),
            PRIMARY KEY(rule_id,revision))''',
        f'''CREATE TABLE IF NOT EXISTS paypal_native_events (
            group_id TEXT NOT NULL REFERENCES paypal_groups(id),
            event_key TEXT NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN ('purchase','funding')),
            currency TEXT NOT NULL, precision INTEGER NOT NULL CHECK({_PRECISION}),
            amount_minor INTEGER NOT NULL CHECK({_MONEY}),
            cad_amount_cents INTEGER,
            cad_authority TEXT,
            cad_transaction_id INTEGER UNIQUE REFERENCES transactions(id),
            category TEXT NOT NULL DEFAULT 'Uncategorized',
            irregular INTEGER NOT NULL DEFAULT 0 CHECK(irregular IN (0,1)),
            group_name TEXT NOT NULL DEFAULT '',
            review_version INTEGER NOT NULL DEFAULT 1 CHECK(review_version>=1),
            manual_override INTEGER NOT NULL DEFAULT 0 CHECK(manual_override IN (0,1)),
            category_provenance TEXT,
            CHECK((kind='purchase' AND amount_minor<0) OR (kind='funding' AND amount_minor!=0)),
            CHECK((cad_amount_cents IS NULL AND cad_authority IS NULL AND cad_transaction_id IS NULL)
                OR (cad_amount_cents IS NOT NULL
                    AND typeof(cad_amount_cents)='integer'
                    AND cad_amount_cents BETWEEN -9007199254740991 AND 9007199254740991
                    AND cad_authority IS NOT NULL
                    AND cad_authority IN ('source_cad','paypal_conversion','matched_charge')
                    AND ((amount_minor<0 AND cad_amount_cents<0)
                        OR (amount_minor>0 AND cad_amount_cents>0)))),
            PRIMARY KEY(group_id,event_key))''',
        '''CREATE TABLE IF NOT EXISTS paypal_native_event_evidence (
            group_id TEXT NOT NULL, event_key TEXT NOT NULL,
            source_id INTEGER NOT NULL REFERENCES currency_sources(id),
            PRIMARY KEY(group_id,event_key,source_id),
            FOREIGN KEY(group_id,event_key) REFERENCES paypal_native_events(group_id,event_key))''',
        '''CREATE TABLE IF NOT EXISTS paypal_currency_matches (
            purchase_group_id TEXT NOT NULL, purchase_event_key TEXT NOT NULL,
            incoming_event_key TEXT NOT NULL,
            outgoing_source_id INTEGER NOT NULL UNIQUE REFERENCES currency_sources(id),
            rule_id INTEGER, rule_revision INTEGER,
            rate_observation_id INTEGER REFERENCES fx_rate_observations(id),
            expected_amount_minor INTEGER NOT NULL
                CHECK(typeof(expected_amount_minor)='integer'
                    AND expected_amount_minor BETWEEN -9007199254740991 AND -1),
            expected_currency TEXT NOT NULL CHECK(expected_currency IN ('CAD','USD','EUR','JPY','GBP')),
            authority TEXT NOT NULL CHECK(authority IN ('automatic','manual')),
            policy_version TEXT NOT NULL,
            evidence_json TEXT NOT NULL,
            operation_id TEXT REFERENCES planning_receipts(operation_id) DEFERRABLE INITIALLY DEFERRED,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CHECK((rule_id IS NULL AND rule_revision IS NULL)
                OR (rule_id IS NOT NULL AND rule_revision IS NOT NULL)),
            PRIMARY KEY(purchase_group_id,purchase_event_key),
            UNIQUE(purchase_group_id,incoming_event_key),
            FOREIGN KEY(purchase_group_id,purchase_event_key)
                REFERENCES paypal_native_events(group_id,event_key),
            FOREIGN KEY(purchase_group_id,incoming_event_key)
                REFERENCES paypal_native_events(group_id,event_key),
            FOREIGN KEY(rule_id,rule_revision)
                REFERENCES account_fx_rule_versions(rule_id,revision))''',
    )
    for statement in statements:
        db.execute(statement)
    for action in ('INSERT', 'UPDATE'):
        db.execute(f'''CREATE TRIGGER IF NOT EXISTS currency_source_owner_{action.lower()}
            BEFORE {action} ON currency_sources BEGIN
            SELECT CASE WHEN NOT EXISTS(
                SELECT 1 FROM imports i WHERE i.id=NEW.import_id AND i.account_id=NEW.account_id)
                OR (NEW.transaction_id IS NOT NULL AND NOT EXISTS(
                    SELECT 1 FROM transactions t WHERE t.id=NEW.transaction_id
                    AND t.account_id=NEW.account_id AND t.import_id=NEW.import_id
                    AND t.source_row=NEW.source_row))
            THEN RAISE(ABORT,'Native source account or transaction does not match its import.') END;
            END''')
        db.execute(f'''CREATE TRIGGER IF NOT EXISTS native_event_evidence_owner_{action.lower()}
            BEFORE {action} ON paypal_native_event_evidence BEGIN
            SELECT CASE WHEN NOT EXISTS(
                SELECT 1 FROM currency_sources s JOIN paypal_groups g ON g.id=NEW.group_id
                JOIN paypal_group_evidence e ON e.group_id=g.id
                    AND e.import_id=s.import_id AND e.source_row=s.source_row
                WHERE s.id=NEW.source_id AND s.account_id=g.account_id)
            THEN RAISE(ABORT,'Native event evidence does not belong to its PayPal group.') END;
            END''')
        db.execute(f'''CREATE TRIGGER IF NOT EXISTS currency_match_roles_{action.lower()}
            BEFORE {action} ON paypal_currency_matches BEGIN
            SELECT CASE WHEN NOT EXISTS(
                SELECT 1 FROM paypal_native_events p
                JOIN paypal_native_events f ON f.group_id=p.group_id AND f.kind='funding'
                JOIN paypal_groups g ON g.id=p.group_id
                JOIN currency_sources s ON s.id=NEW.outgoing_source_id
                WHERE p.group_id=NEW.purchase_group_id AND p.event_key=NEW.purchase_event_key
                    AND p.kind='purchase' AND f.event_key=NEW.incoming_event_key
                    AND f.amount_minor>0 AND s.amount_minor<0
                    AND s.account_id!=g.account_id AND s.currency=NEW.expected_currency
                    AND NOT EXISTS(SELECT 1 FROM paypal_funding_matches m
                        WHERE m.transaction_id=s.transaction_id)
                    AND (NEW.rule_id IS NULL OR EXISTS(
                        SELECT 1 FROM account_fx_rules r
                        WHERE r.id=NEW.rule_id AND r.account_id=s.account_id)))
            THEN RAISE(ABORT,'Currency match account, direction or event roles are invalid.') END;
            END''')
    for action in ('INSERT', 'UPDATE'):
        db.execute(f'''CREATE TRIGGER IF NOT EXISTS paypal_legacy_currency_match_{action.lower()}
            BEFORE {action} ON paypal_funding_matches BEGIN
            SELECT CASE WHEN EXISTS(
                SELECT 1 FROM paypal_currency_matches m
                JOIN currency_sources s ON s.id=m.outgoing_source_id
                WHERE s.transaction_id=NEW.transaction_id)
            THEN RAISE(ABORT,'Outgoing bank charge already has a currency match.') END;
            END''')
    db.execute('''CREATE TRIGGER IF NOT EXISTS account_fx_rule_account_immutable
        BEFORE UPDATE OF account_id ON account_fx_rules BEGIN
        SELECT RAISE(ABORT,'A conversion rule cannot change its account.');
        END''')
    for table in ('fx_rate_observations', 'fx_rate_batches', 'account_fx_rule_versions'):
        for action in ('UPDATE', 'DELETE'):
            db.execute(f'''CREATE TRIGGER IF NOT EXISTS {table}_immutable_{action.lower()}
                BEFORE {action} ON {table} BEGIN
                SELECT RAISE(ABORT,'Referenced currency evidence is immutable; add a new version.');
                END''')


def migrate_holidays(db):
    """Versioned Bank of Canada holiday feed batches; the union of all batches is the local record."""
    db.execute('''CREATE TABLE IF NOT EXISTS fx_holiday_batches (
        id TEXT PRIMARY KEY CHECK(length(id)=64),
        provider TEXT NOT NULL CHECK(provider='bank-of-canada'),
        retrieved_at TEXT NOT NULL,
        content_sha256 TEXT NOT NULL CHECK(length(content_sha256)=64))''')
    db.execute('''CREATE TABLE IF NOT EXISTS fx_holidays (
        id INTEGER PRIMARY KEY,
        batch_id TEXT NOT NULL REFERENCES fx_holiday_batches(id),
        uid TEXT NOT NULL CHECK(length(uid) BETWEEN 1 AND 1000),
        holiday_date TEXT NOT NULL CHECK(holiday_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        summary TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        UNIQUE(batch_id,uid,holiday_date))''')
    db.execute('CREATE INDEX IF NOT EXISTS fx_holidays_date ON fx_holidays(holiday_date,id)')
    for table in ('fx_holidays', 'fx_holiday_batches'):
        for action in ('UPDATE', 'DELETE'):
            db.execute(f'''CREATE TRIGGER IF NOT EXISTS {table}_immutable_{action.lower()}
                BEFORE {action} ON {table} BEGIN
                SELECT RAISE(ABORT,'Holiday feed versions are immutable; add a new version.');
                END''')
