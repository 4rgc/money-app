"""Read and build the replaceable public merchant search index."""
import json
import os
from pathlib import Path
import shutil
import sqlite3
from difflib import SequenceMatcher
from urllib.parse import quote

from money.normalization import NORMALIZATION_VERSION, normalize_description


INDEX_FORMAT_VERSION = 1
MAX_QUERY_LENGTH = 4096


def _validate_query(text, country, limit):
    if not isinstance(text, str) or not text.strip():
        raise ValueError('Query must be non-empty text.')
    if len(text) > MAX_QUERY_LENGTH:
        raise ValueError(f'Query must be at most {MAX_QUERY_LENGTH} characters.')
    if country is not None and country not in {'CA', 'JP'}:
        raise ValueError('Country must be CA, JP or omitted.')
    if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 500:
        raise ValueError('Search limit must be an integer from 1 to 500.')


_SCHEMA = (
    '''CREATE TABLE metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL)''',
    '''CREATE TABLE merchants (
        id TEXT PRIMARY KEY,
        canonical_name TEXT NOT NULL,
        brand_id TEXT NOT NULL DEFAULT '',
        country TEXT NOT NULL CHECK(country IN ('CA', 'JP')),
        address_freeform TEXT NOT NULL DEFAULT '',
        locality TEXT NOT NULL DEFAULT '',
        region TEXT NOT NULL DEFAULT '',
        postcode TEXT NOT NULL DEFAULT '',
        basic_category TEXT NOT NULL DEFAULT '',
        taxonomy_json TEXT NOT NULL DEFAULT '{}',
        confidence REAL,
        operating_status TEXT NOT NULL DEFAULT '',
        feature_version INTEGER NOT NULL,
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        names_json TEXT NOT NULL,
        brand_json TEXT NOT NULL DEFAULT '{}',
        sources_json TEXT NOT NULL,
        UNIQUE(source, source_id))''',
    '''CREATE TABLE merchant_aliases (
        id INTEGER PRIMARY KEY,
        merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
        alias TEXT NOT NULL,
        normalized_alias TEXT NOT NULL,
        alias_type TEXT NOT NULL,
        UNIQUE(merchant_id, normalized_alias, alias_type))''',
    '''CREATE INDEX idx_alias_normalized ON merchant_aliases(normalized_alias)''',
    '''CREATE INDEX idx_merchants_country ON merchants(country)''',
    '''CREATE VIRTUAL TABLE merchant_search USING fts5(
        normalized_alias,
        content='merchant_aliases',
        content_rowid='id',
        tokenize='trigram')''',
)


_FTS_TRIGGERS = (
    '''CREATE TRIGGER merchant_aliases_ai AFTER INSERT ON merchant_aliases BEGIN
        INSERT INTO merchant_search(rowid, normalized_alias)
        VALUES (new.id, new.normalized_alias);
    END''',
    '''CREATE TRIGGER merchant_aliases_ad AFTER DELETE ON merchant_aliases BEGIN
        INSERT INTO merchant_search(merchant_search, rowid, normalized_alias)
        VALUES ('delete', old.id, old.normalized_alias);
    END''',
    '''CREATE TRIGGER merchant_aliases_au AFTER UPDATE ON merchant_aliases BEGIN
        INSERT INTO merchant_search(merchant_search, rowid, normalized_alias)
        VALUES ('delete', old.id, old.normalized_alias);
        INSERT INTO merchant_search(rowid, normalized_alias)
        VALUES (new.id, new.normalized_alias);
    END''',
)


def normalize_alias(value):
    variants = normalize_description(value).variants
    return variants[1] if len(variants) > 1 else variants[0]


def _json_object(raw):
    if raw in (None, ''):
        return {}
    value = json.loads(raw) if isinstance(raw, str) else raw
    return value if isinstance(value, dict) else {}


def _name_aliases(raw, prefix='name'):
    names = _json_object(raw)
    aliases = []
    primary = names.get('primary')
    if isinstance(primary, str) and primary.strip():
        aliases.append((primary.strip(), prefix + '_primary'))
    common = names.get('common')
    if isinstance(common, str) and common.strip():
        aliases.append((common.strip(), prefix + '_common'))
    elif isinstance(common, dict):
        aliases.extend(
            (value.strip(), prefix + '_common')
            for value in common.values() if isinstance(value, str) and value.strip()
        )
    for rule in names.get('rules') or ():
        if isinstance(rule, dict) and isinstance(rule.get('value'), str) and rule['value'].strip():
            aliases.append((rule['value'].strip(), prefix + '_rule'))
    return aliases


def aliases_for(row):
    aliases = [(row['canonical_name'].strip(), 'name_primary')]
    aliases.extend(_name_aliases(row.get('names_json')))
    brand = _json_object(row.get('brand_json'))
    aliases.extend(_name_aliases(brand.get('names'), 'brand'))
    return list(dict.fromkeys(aliases))


def assert_fts5_trigram(db):
    try:
        db.execute("CREATE VIRTUAL TABLE temp.trigram_check USING fts5(value, tokenize='trigram')")
        db.execute("INSERT INTO trigram_check(value) VALUES ('セイコーマート')")
        found = db.execute(
            "SELECT count(*) FROM trigram_check WHERE trigram_check MATCH 'イコー'"
        ).fetchone()[0]
        db.execute('DROP TABLE trigram_check')
    except sqlite3.Error as error:
        raise RuntimeError('SQLite FTS5 with trigram tokenization is required.') from error
    if found != 1:
        raise RuntimeError('SQLite trigram tokenizer failed its Japanese substring check.')


def _text(value):
    return '' if value is None else str(value)


def create_index(path, rows, metadata):
    """Create and validate a new merchant index at a non-existent path."""
    path = Path(path)
    if path.exists():
        raise RuntimeError(f'Staging index already exists: {path}')
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    try:
        db.execute('PRAGMA foreign_keys = ON')
        assert_fts5_trigram(db)
        for statement in _SCHEMA:
            db.execute(statement)
        with db:
            index_metadata = {
                'index_format_version': INDEX_FORMAT_VERSION,
                'normalization_version': NORMALIZATION_VERSION,
                **metadata,
            }
            db.executemany(
                'INSERT INTO metadata(key,value) VALUES(?,?)',
                ((key, json.dumps(value, ensure_ascii=False, sort_keys=True))
                 for key, value in index_metadata.items()),
            )
            for row in rows:
                source_id = _text(row['source_id']).strip()
                canonical_name = _text(row['canonical_name']).strip()
                country = _text(row['country']).strip()
                if not source_id or not canonical_name or country not in {'CA', 'JP'}:
                    raise RuntimeError('Merchant rows require source ID, name and CA/JP country.')
                merchant_id = 'overture:' + source_id
                confidence = row.get('confidence')
                confidence = None if confidence is None else float(confidence)
                db.execute('''INSERT INTO merchants(
                    id,canonical_name,brand_id,country,address_freeform,locality,region,postcode,
                    basic_category,taxonomy_json,confidence,operating_status,feature_version,
                    source,source_id,names_json,brand_json,sources_json
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''', (
                    merchant_id, canonical_name, _text(row.get('brand_wikidata')), country,
                    _text(row.get('address_freeform')), _text(row.get('locality')),
                    _text(row.get('region')), _text(row.get('postcode')),
                    _text(row.get('basic_category')), _text(row.get('taxonomy_json') or '{}'),
                    confidence, _text(row.get('operating_status')),
                    int(row.get('feature_version') or 0), 'overture', source_id,
                    _text(row.get('names_json') or '{}'), _text(row.get('brand_json') or '{}'),
                    _text(row.get('sources_json') or '[]'),
                ))
                for alias, alias_type in aliases_for(row):
                    db.execute('''INSERT OR IGNORE INTO merchant_aliases(
                        merchant_id,alias,normalized_alias,alias_type) VALUES(?,?,?,?)''',
                        (merchant_id, alias, normalize_alias(alias), alias_type))
            db.execute("INSERT INTO merchant_search(merchant_search) VALUES('rebuild')")
            for statement in _FTS_TRIGGERS:
                db.execute(statement)
        validate_index(db)
        db.execute('PRAGMA optimize')
    except Exception:
        db.close()
        if path.exists():
            path.unlink()
        raise
    else:
        db.close()


def validate_index(db):
    integrity = db.execute('PRAGMA integrity_check').fetchone()[0]
    if integrity != 'ok':
        raise RuntimeError('Merchant index integrity check failed: ' + integrity)
    if db.execute('PRAGMA foreign_key_check').fetchone() is not None:
        raise RuntimeError('Merchant index has broken foreign keys.')
    merchant_count = db.execute('SELECT count(*) FROM merchants').fetchone()[0]
    alias_count = db.execute('SELECT count(*) FROM merchant_aliases').fetchone()[0]
    countries = dict(db.execute('SELECT country,count(*) FROM merchants GROUP BY country'))
    if merchant_count == 0 or alias_count < merchant_count or set(countries) != {'CA', 'JP'}:
        raise RuntimeError(
            f'Merchant index has invalid counts: merchants={merchant_count}, '
            f'aliases={alias_count}, countries={countries!r}'
        )
    return {'merchants': merchant_count, 'aliases': alias_count, 'countries': countries}


def _validate_file(path):
    uri = 'file:' + quote(str(Path(path).resolve())) + '?mode=ro'
    db = sqlite3.connect(uri, uri=True)
    try:
        return validate_index(db)
    finally:
        db.close()


def activate_index(staging, active):
    """Validate and atomically replace active, retaining one rollback copy."""
    staging, active = Path(staging), Path(active)
    _validate_file(staging)
    active.parent.mkdir(parents=True, exist_ok=True)
    previous = active.with_name(active.name + '.previous')
    backup_temp = active.with_name(active.name + '.previous.tmp')
    if backup_temp.exists():
        backup_temp.unlink()
    if active.exists():
        _validate_file(active)
        shutil.copy2(active, backup_temp)
        _validate_file(backup_temp)
        os.replace(backup_temp, previous)
    os.replace(staging, active)
    return previous if previous.exists() else None


def rollback_index(active):
    """Atomically reactivate the rollback copy and retain the replaced index."""
    active = Path(active)
    previous = active.with_name(active.name + '.previous')
    if not active.exists() or not previous.exists():
        raise RuntimeError('Both active and previous merchant indexes are required for rollback.')
    _validate_file(active)
    _validate_file(previous)
    current_temp = active.with_name(active.name + '.rollback.tmp')
    if current_temp.exists():
        current_temp.unlink()
    shutil.copy2(active, current_temp)
    os.replace(previous, active)
    os.replace(current_temp, previous)


class MerchantIndex:
    def __init__(self, path):
        uri = 'file:' + quote(str(Path(path).resolve())) + '?mode=ro&immutable=1'
        self.db = sqlite3.connect(uri, uri=True)
        self.db.row_factory = sqlite3.Row

    def close(self):
        self.db.close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def metadata(self):
        return {row['key']: json.loads(row['value']) for row in self.db.execute('SELECT * FROM metadata')}

    def exact(self, text, country=None, limit=20):
        _validate_query(text, country, limit)
        normalized = normalize_alias(text)
        parameters = [normalized]
        country_sql = ''
        if country is not None:
            if country not in {'CA', 'JP'}:
                raise ValueError('Country must be CA, JP or omitted.')
            country_sql = ' AND m.country=?'
            parameters.append(country)
        parameters.append(limit)
        return [dict(row) for row in self.db.execute(f'''
            WITH matches AS (
                SELECT m.*,a.alias,a.normalized_alias,a.alias_type,a.id AS alias_id,
                       ROW_NUMBER() OVER (
                           PARTITION BY m.id
                           ORDER BY a.normalized_alias,a.alias_type,a.alias,a.id
                       ) AS alias_number
                FROM merchant_aliases a JOIN merchants m ON m.id=a.merchant_id
                WHERE a.normalized_alias=?{country_sql}
            )
            SELECT * FROM matches WHERE alias_number=1
            ORDER BY confidence DESC,matches.id,normalized_alias,alias_type,alias,alias_id
            LIMIT ?
        ''', parameters)]

    def substring(self, text, country=None, limit=20):
        _validate_query(text, country, limit)
        normalized = normalize_alias(text)
        if len(normalized) < 3:
            return []
        phrase = '"' + normalized.replace('"', '""') + '"'
        parameters = [phrase]
        country_sql = ''
        if country is not None:
            if country not in {'CA', 'JP'}:
                raise ValueError('Country must be CA, JP or omitted.')
            country_sql = ' AND m.country=?'
            parameters.append(country)
        parameters.append(limit)
        return [dict(row) for row in self.db.execute(f'''
            WITH raw_matches AS MATERIALIZED (
                SELECT m.*,a.alias,a.normalized_alias,a.alias_type,a.id AS alias_id,
                       bm25(merchant_search) AS search_rank
                FROM merchant_search
                JOIN merchant_aliases a ON a.id=merchant_search.rowid
                JOIN merchants m ON m.id=a.merchant_id
                WHERE merchant_search MATCH ?{country_sql}
            ), matches AS (
                SELECT raw_matches.*,
                       ROW_NUMBER() OVER (
                           PARTITION BY raw_matches.id
                           ORDER BY search_rank,normalized_alias,
                                    alias_type,alias,alias_id
                       ) AS alias_number
                FROM raw_matches
            )
            SELECT * FROM matches WHERE alias_number=1
            ORDER BY search_rank,confidence DESC,matches.id,
                     normalized_alias,alias_type,alias,alias_id
            LIMIT ?
        ''', parameters)]

    def candidates(self, text, country=None, limit=10, source_profile=None):
        """Return a bounded, evidence-ranked union of exact, trigram and fuzzy matches."""
        _validate_query(text, country, limit)
        if limit > 50:
            raise ValueError('Candidate limit must be an integer from 1 to 50.')
        normalized = normalize_description(text, source_profile=source_profile).variants
        candidates = {}

        def add(rows, method, query):
            for row in rows:
                item = candidates.setdefault(row['id'], {
                    **row,
                    'retrieval_features': {
                        'exact': False,
                        'substring': False,
                        'fuzzy_similarity': 0.0,
                        'matched_variant': query,
                    },
                })
                features = item['retrieval_features']
                stronger = (
                    method == 'exact'
                    or (method == 'substring' and not features['exact'] and not features['substring'])
                )
                if stronger:
                    item['alias'] = row['alias']
                    item['normalized_alias'] = row['normalized_alias']
                    item['alias_type'] = row['alias_type']
                    features['matched_variant'] = query
                if method == 'exact':
                    features['exact'] = True
                elif method == 'substring':
                    features['substring'] = True
                else:
                    score = SequenceMatcher(None, query, row['normalized_alias']).ratio()
                    if score > features['fuzzy_similarity']:
                        features['fuzzy_similarity'] = score
                        if not features['exact'] and not features['substring']:
                            item['alias'] = row['alias']
                            item['normalized_alias'] = row['normalized_alias']
                            item['alias_type'] = row['alias_type']
                            features['matched_variant'] = query

        for variant in normalized:
            add(self.exact(variant, country, 100), 'exact', variant)
        for variant in normalized:
            if len(variant) >= 3 and len(candidates) < limit * 5:
                add(self.substring(variant, country, limit * 5), 'substring', variant)

        # FTS5 retrieves aliases sharing any of the query's trigrams, then a
        # string similarity score ranks likely misspellings. Bound both query
        # size and rows read so long statements cannot cause unbounded work.
        for variant in normalized[:8]:
            grams = list(dict.fromkeys(
                variant[index:index + 3] for index in range(min(len(variant) - 2, 24))
            ))
            if not grams or len(candidates) >= limit * 10:
                continue
            match = ' OR '.join('"' + gram.replace('"', '""') + '"' for gram in grams)
            parameters = [match]
            country_sql = ''
            if country is not None:
                country_sql = ' AND m.country=?'
                parameters.append(country)
            parameters.append(limit * 10)
            rows = self.db.execute(f'''
                SELECT m.*,a.alias,a.normalized_alias,a.alias_type,
                       bm25(merchant_search) AS search_rank
                FROM merchant_search
                JOIN merchant_aliases a ON a.id=merchant_search.rowid
                JOIN merchants m ON m.id=a.merchant_id
                WHERE merchant_search MATCH ?{country_sql}
                ORDER BY search_rank,m.id,a.normalized_alias,a.alias_type,a.alias,a.id LIMIT ?
            ''', parameters)
            for row in rows:
                score = SequenceMatcher(None, variant, row['normalized_alias']).ratio()
                if score >= 0.45:
                    item = candidates.setdefault(row['id'], {
                        **dict(row),
                        'retrieval_features': {
                            'exact': False, 'substring': False,
                            'fuzzy_similarity': score, 'matched_variant': variant,
                        },
                    })
                    features = item['retrieval_features']
                    if score > features['fuzzy_similarity']:
                        features['fuzzy_similarity'] = score
                        if not features['exact'] and not features['substring']:
                            item['alias'] = row['alias']
                            item['normalized_alias'] = row['normalized_alias']
                            item['alias_type'] = row['alias_type']
                            features['matched_variant'] = variant

        values = list(candidates.values())
        values.sort(key=lambda item: (
            not item['retrieval_features']['exact'],
            not item['retrieval_features']['substring'],
            -item['retrieval_features']['fuzzy_similarity'],
            -(item.get('confidence') or 0), item['id'],
            item['normalized_alias'], item['alias_type'],
        ))
        return values[:limit]


def corroborate_branch(path, anchor, candidate, location='', country=None):
    """Return bounded optional place evidence; never supplies identity/category."""
    if not path:
        return {'status': 'unavailable', 'method': 'none'}
    try:
        if not Path(path).is_file():
            return {'status': 'unavailable', 'method': 'none'}
        signature = _index_signature(path)
        with MerchantIndex(path) as index:
            # Fetch one beyond the operating bound. A full bound cannot prove
            # that a competing source brand was not hidden by ordering.
            anchors = index.exact(anchor, limit=6)
            candidates = index.exact(candidate, limit=6)
    except (OSError, sqlite3.Error, ValueError, RuntimeError):
        return {'status': 'unavailable', 'method': 'none'}
    try:
        if signature != _index_signature(path):
            return {'status': 'unavailable', 'method': 'index_changed_during_lookup'}
    except OSError:
        return {'status': 'unavailable', 'method': 'index_changed_during_lookup'}
    if len(anchors) > 5 or len(candidates) > 5:
        return {'status': 'ambiguous', 'method': 'exact_results_truncated',
                'index_signature': signature}
    if country in ('CA', 'JP'):
        if (any(row['country'] != country for row in anchors)
                or any(row['country'] != country for row in candidates)):
            return {'status': 'conflict', 'method': 'source_country_mismatch',
                    'index_signature': signature}
    if anchors and candidates:
        anchor_brands = {row.get('brand_id') for row in anchors if row.get('brand_id')}
        candidate_brands = {row.get('brand_id') for row in candidates if row.get('brand_id')}
        # Only source-provided brand IDs establish a relationship. Do not infer
        # identity from names or select arbitrarily among competing brands.
        if (len(anchor_brands) != 1 or len(candidate_brands) != 1
                or len(anchor_brands | candidate_brands) != 1
                or any(not row.get('brand_id') for row in anchors + candidates)):
            return {'status': 'conflict' if anchor_brands and candidate_brands
                    and anchor_brands.isdisjoint(candidate_brands) else 'ambiguous',
                    'method': 'competing_source_brands' if anchor_brands != candidate_brands
                    else 'exact_place_name',
                    'index_signature': signature}
        brand_id = next(iter(anchor_brands))
        cue = normalize_alias(location) if location else ''
        if cue:
            matching = [row for row in candidates
                        if row.get('locality')
                        and normalize_alias(row['locality']) in cue]
            if len(matching) != 1:
                return {'status': 'conflict' if not matching else 'ambiguous',
                        'method': 'brand_and_location',
                        'brand_id': brand_id, 'index_signature': signature}
            right = matching[0]
            return {'status': 'corroborated', 'method': 'source_brand_relationship',
                    'brand_id': brand_id, 'locality': right.get('locality', '').strip(),
                    'branch_id': right['id'], 'index_signature': signature}
        return {'status': 'corroborated', 'method': 'source_brand_relationship',
                'brand_id': brand_id, 'locality': '', 'index_signature': signature}
    return {'status': 'unknown', 'method': 'no_exact_source_brand_relationship',
            'index_signature': signature}


def _index_signature(path):
    stat = Path(path).stat()
    return [stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns]


def branch_proof_is_current(path, proof):
    signature = proof.get('index_signature') if isinstance(proof, dict) else None
    if signature is None:
        return True
    try:
        return signature == _index_signature(path)
    except OSError:
        return False
