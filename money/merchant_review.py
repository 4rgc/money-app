"""Local, human-confirmed grouped merchant-label review workspace."""
import csv
from collections import deque
import hashlib
import io
import json
from pathlib import Path
import sqlite3
import unicodedata
import uuid

from money.merchant_eval_prep import REVIEW_FIELDS, _read_review
from money.merchant_index import MerchantIndex
from money.normalization import NORMALIZATION_VERSION, normalize_description

_SCHEMA_VERSION = 2
_MAX_ROWS = 100_000
_MAX_TEXT = 4096
_MAX_QUERY_TEXT = 2000
_MAX_SOURCE_BYTES = 20 * 1024 * 1024
_MAX_ID = 128
_MAX_NAME = 200


class ReviewConflict(ValueError):
    """The review group or its candidate snapshot changed before the decision."""


def _key_text(value):
    return ' '.join(unicodedata.normalize('NFKC', value).casefold().split())


def _fingerprint(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


class MerchantReview:
    def __init__(self, db_path, labels_path, index_path=None):
        self.db_path = Path(db_path)
        self.labels_path = Path(labels_path)
        self.index_path = Path(index_path) if index_path else None
        if not self.labels_path.is_file():
            raise ValueError('Prepared labels source is unavailable.')
        if self.labels_path.stat().st_size > _MAX_SOURCE_BYTES:
            raise ValueError('Prepared labels source exceeds the size limit.')
        fingerprint = _fingerprint(self.labels_path)
        rows = _read_review(self.labels_path)
        if len(rows) > _MAX_ROWS:
            raise ValueError('Prepared labels source exceeds the row limit.')
        if any(len(row['description']) > _MAX_TEXT or len(row['location']) > _MAX_TEXT
               for row in rows):
            raise ValueError('Prepared labels source contains oversized text.')
        if any(row['label_status'] == 'confirmed' and
               row['merchant_id'].startswith('missing:') for row in rows):
            raise ValueError('Prepared labels contain an unlinked synthetic merchant ID.')
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        existed = self.db_path.exists()
        self.db = sqlite3.connect(self.db_path, timeout=10)
        self.db.row_factory = sqlite3.Row
        self.db.execute('PRAGMA foreign_keys=ON')
        try:
            tables = {row[0] for row in self.db.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
            if existed and tables:
                if tables != {'metadata', 'groups', 'evidence', 'decisions', 'merchant_groups'}:
                    raise ValueError('Review workspace has an unknown schema.')
                metadata = dict(self.db.execute('SELECT key,value FROM metadata'))
                if metadata.get('schema_version') != str(_SCHEMA_VERSION):
                    raise ValueError('Review workspace has an unknown schema.')
                if metadata.get('normalization_version') != NORMALIZATION_VERSION:
                    raise ValueError('Review workspace normalization version is incompatible.')
                required = {'evidence_id','group_id','source_file','source_row','description',
                            'location','merchant_id','merchant_group_id','label_status',
                            'category','category_status'}
                if not required <= {r[1] for r in self.db.execute('PRAGMA table_info(evidence)')}:
                    raise ValueError('Review workspace has an unknown schema.')
                if metadata.get('source_fingerprint') != fingerprint:
                    raise ValueError('Prepared labels source changed; refusing to replace review data.')
                # Older review workspaces treated top-K absence as a confirmed NIL.
                # Retain the saved name/group, but revoke that unsupported gold label.
                self.db.execute('BEGIN IMMEDIATE')
                self.db.execute('''UPDATE groups SET status='uncertain',label_status='pending',
                    merchant_id='' WHERE id IN
                    (SELECT group_id FROM decisions WHERE action='missing_merchant')''')
                self.db.commit()
                return
            if tables:
                raise ValueError('Review workspace is not empty.')
            self.db.execute('BEGIN IMMEDIATE')
            self._create()
            self._load(rows, fingerprint)
            self.db.commit()
        except Exception:
            if self.db.in_transaction:
                self.db.rollback()
            self.db.close()
            raise

    def close(self):
        self.db.close()

    def _create(self):
        for statement in ('''
          CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL)''', '''
          CREATE TABLE groups(id TEXT PRIMARY KEY,country TEXT NOT NULL,description TEXT NOT NULL,
            location TEXT NOT NULL,normalized_description TEXT NOT NULL,
            normalized_location TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'pending',merchant_id TEXT NOT NULL DEFAULT '',
            merchant_group_id TEXT NOT NULL DEFAULT '',label_status TEXT NOT NULL DEFAULT 'pending')''', '''
          CREATE TABLE evidence(evidence_id TEXT PRIMARY KEY,group_id TEXT NOT NULL REFERENCES groups(id),
            source_file TEXT NOT NULL,source_row TEXT NOT NULL,description TEXT NOT NULL,
            location TEXT NOT NULL,merchant_id TEXT NOT NULL,merchant_group_id TEXT NOT NULL,
            label_status TEXT NOT NULL,category TEXT NOT NULL,category_status TEXT NOT NULL)''', '''
          CREATE TABLE decisions(group_id TEXT PRIMARY KEY REFERENCES groups(id),action TEXT NOT NULL,
            candidate_id TEXT NOT NULL,merchant_name TEXT NOT NULL,merchant_id TEXT NOT NULL,
            merchant_group_id TEXT NOT NULL,snapshot TEXT NOT NULL,index_metadata TEXT NOT NULL)''', '''
          CREATE TABLE merchant_groups(id TEXT PRIMARY KEY,display_name TEXT NOT NULL,
            identity TEXT NOT NULL)'''):
            self.db.execute(statement)

    def _load(self, rows, fingerprint):
        grouped = {}
        for row in rows:
            desc, loc = _key_text(row['description']), _key_text(row['location'])
            key = (row['country'], desc, loc)
            grouped.setdefault(key, []).append(row)
        with self.db:
            self.db.executemany('INSERT INTO metadata VALUES(?,?)', (
                ('schema_version', str(_SCHEMA_VERSION)),
                ('source_fingerprint', fingerprint),
                ('normalization_version', NORMALIZATION_VERSION)))
            for key, items in grouped.items():
                explicit = [r for r in items if r['label_status'] == 'confirmed']
                identities = {(r['merchant_id'], r['merchant_group_id']) for r in explicit}
                if len(identities) > 1:
                    raise ValueError('Prepared labels contain conflicting confirmed group labels.')
                gid = str(uuid.uuid4())
                first = items[0]
                if len(explicit) == len(items):
                    mid, mgid = next(iter(identities))
                    status, label = 'confirmed', 'confirmed'
                else:
                    mid = mgid = ''
                    status, label = 'pending', 'pending'
                self.db.execute('''INSERT INTO groups(id,country,description,location,
                    normalized_description,normalized_location,status,merchant_id,
                    merchant_group_id,label_status) VALUES(?,?,?,?,?,?,?,?,?,?)''',
                    (gid, key[0], first['description'][:_MAX_TEXT], first['location'][:_MAX_TEXT],
                     key[1], key[2], status, mid, mgid, label))
                for row in items:
                    self.db.execute('INSERT INTO evidence VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                                    (row['evidence_id'], gid, row['source_file'],
                                     row['source_row'], row['description'], row['location'],
                                     row['merchant_id'], row['merchant_group_id'],
                                     row['label_status'], row['category'], row['category_status']))
                for confirmed_row in explicit:
                    mgid, mid = confirmed_row['merchant_group_id'], confirmed_row['merchant_id']
                    name = mid.removeprefix('missing:')
                    self.db.execute('INSERT OR IGNORE INTO merchant_groups VALUES(?,?,?)',
                                    (mgid, name, mid))

    def _index(self):
        if not self.index_path or not self.index_path.is_file():
            return None, {'available': False}
        index = None
        try:
            index = MerchantIndex(self.index_path)
            metadata = index.metadata()
            tables = {r[0] for r in index.db.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
            if (metadata.get('index_format_version') != 1 or
                    metadata.get('normalization_version') != NORMALIZATION_VERSION or
                    not {'merchants', 'merchant_aliases', 'metadata', 'merchant_search'} <= tables):
                index.close()
                return None, {'available': False}
            index.db.execute('''SELECT m.id,m.canonical_name,m.brand_id,m.country,m.locality,
                m.address_freeform FROM merchants m LIMIT 0''')
            index.db.execute('''SELECT a.merchant_id,a.alias,a.normalized_alias
                FROM merchant_aliases a LIMIT 0''')
            return index, {'available': True}
        except Exception:
            if index:
                index.close()
            return None, {'available': False}

    def _index_metadata(self, index):
        if index is None:
            return {}
        return index.metadata()

    def info(self):
        counts = {status: 0 for status in ('pending', 'confirmed', 'uncertain')}
        counts.update({row['status']: row['n'] for row in self.db.execute(
            'SELECT status,count(*) n FROM groups GROUP BY status')})
        country_counts = {}
        for country in ('CA', 'JP'):
            group_counts = {s: 0 for s in counts}
            group_counts.update({row['status']: row['n'] for row in self.db.execute(
                'SELECT status,count(*) n FROM groups WHERE country=? GROUP BY status', (country,))})
            evidence_counts = self._effective_evidence_counts(country)
            country_counts[country] = {
                'groups': group_counts, 'evidence': evidence_counts,
                'group_total': sum(group_counts.values()),
                'evidence_total': sum(evidence_counts.values()),
            }
        evidence_counts = self._effective_evidence_counts()
        index, state = self._index()
        if index:
            index.close()
        names = [dict(row) for row in self.db.execute(
            'SELECT id,display_name FROM merchant_groups ORDER BY display_name COLLATE NOCASE')]
        unlinked_groups = self.db.execute('''SELECT count(*) FROM decisions d JOIN groups g
            ON g.id=d.group_id WHERE d.action='missing_merchant' AND g.status='uncertain' ''').fetchone()[0]
        unlinked_evidence = self.db.execute('''SELECT count(*) FROM evidence e JOIN groups g
            ON g.id=e.group_id JOIN decisions d ON d.group_id=g.id
            WHERE d.action='missing_merchant' AND g.status='uncertain' ''').fetchone()[0]
        return {'counts': counts, 'evidence_counts': evidence_counts,
                'country_counts': country_counts,
                'known_unlinked': {'groups': unlinked_groups, 'evidence': unlinked_evidence},
                'setup': {'source_loaded': True, 'workspace_ready': True},
                'index_status': state, 'merchant_groups': names}

    def _effective_evidence_counts(self, country=None):
        counts = {s: 0 for s in ('pending', 'confirmed', 'uncertain')}
        clause, params = ('WHERE g.country=?', (country,)) if country else ('', ())
        query = f'''SELECT CASE WHEN g.revision>0 THEN g.label_status
                                ELSE e.label_status END AS effective_status,count(*) n
                    FROM evidence e JOIN groups g ON g.id=e.group_id {clause}
                    GROUP BY effective_status'''
        counts.update({row['effective_status']: row['n']
                       for row in self.db.execute(query, params)})
        return counts

    def groups(self, country=None, status='pending', offset=0, limit=20):
        if country is not None and (not isinstance(country, str) or country not in {'CA', 'JP'}):
            raise ValueError('Country must be CA, JP or omitted.')
        if not isinstance(status, str) or status not in {'pending', 'confirmed', 'uncertain', 'all'}:
            raise ValueError('Invalid review status.')
        if any(isinstance(v, bool) or not isinstance(v, int) or v < 0
               for v in (offset, limit)) or not 1 <= limit <= 100:
            raise ValueError('Invalid page bounds.')
        clauses, params = [], []
        if country:
            clauses.append('country=?'); params.append(country)
        if status != 'all':
            clauses.append('status=?'); params.append(status)
        where = ' WHERE ' + ' AND '.join(clauses) if clauses else ''
        total = self.db.execute('SELECT count(*) FROM groups' + where, params).fetchone()[0]
        rows = self.db.execute('SELECT * FROM groups' + where,
                               params).fetchall()
        by_country = {'CA': [], 'JP': []}
        for row in rows:
            key = json.dumps((row['normalized_description'], row['normalized_location']),
                             ensure_ascii=False, separators=(',', ':'))
            rank = hashlib.sha256(key.encode()).digest()
            by_country[row['country']].append((rank, row))
        for country in by_country:
            by_country[country].sort(key=lambda item: (item[0], item[1]['id']))
        country_rows = {country: deque(row for _, row in by_country[country])
                        for country in by_country}
        ordered = []
        while country_rows['CA'] or country_rows['JP']:
            for country in ('CA', 'JP'):
                if country_rows[country]:
                    ordered.append(country_rows[country].popleft())
        rows = ordered[offset:offset + limit]
        return {'groups': [self._group(row) for row in rows],
                'total': total, 'offset': offset, 'limit': limit}

    def _group(self, row):
        occurrences = self.db.execute('SELECT count(*) FROM evidence WHERE group_id=?',
                                     (row['id'],)).fetchone()[0]
        refs = [dict(e) for e in self.db.execute(
            'SELECT evidence_id,source_file,source_row FROM evidence WHERE group_id=? ORDER BY evidence_id LIMIT 100',
            (row['id'],))]
        decision = self.db.execute('SELECT merchant_name FROM decisions WHERE group_id=?',
                                   (row['id'],)).fetchone()
        if row['revision'] > 0:
            confirmed_occurrences = occurrences if row['label_status'] == 'confirmed' else 0
        else:
            confirmed_occurrences = self.db.execute('''SELECT count(*) FROM evidence
                WHERE group_id=? AND label_status='confirmed' ''', (row['id'],)).fetchone()[0]
        merchant_group = self.db.execute(
            'SELECT display_name FROM merchant_groups WHERE id=?',
            (row['merchant_group_id'],)).fetchone() if row['merchant_group_id'] else None
        return {'id': row['id'], 'country': row['country'], 'description': row['description'],
                'location': row['location'], 'occurrences': occurrences, 'revision': row['revision'],
                'status': row['status'],
                'confirmed_occurrences': confirmed_occurrences,
                'merchant_name': decision['merchant_name'] if decision else
                    (merchant_group['display_name'] if merchant_group else ''),
                'merchant_group_display_name': merchant_group['display_name'] if merchant_group else '',
                'evidence': refs}

    def options(self, group_id, search=None):
        self._validate_id(group_id)
        query = self._validate_search(search)
        row = self.db.execute('SELECT * FROM groups WHERE id=?', (group_id,)).fetchone()
        if row is None:
            raise ValueError('Unknown review group.')
        index, state = self._index()
        try:
            metadata = self._index_metadata(index)
            lookup_text = query or row['description']
            if index and len(lookup_text) > _MAX_QUERY_TEXT:
                candidates = []
                state = {'available': True, 'query_available': False,
                         'reason': 'query_too_long'}
            else:
                candidates = index.candidates(lookup_text, row['country'], 10) if index else []
        except Exception:
            if index:
                index.close()
            index, state, metadata, candidates = None, {'available': False}, {}, []
        finally:
            if index:
                index.close()
        snap = self._snapshot(row, metadata, candidates, query,
                              self._evidence_fingerprint(group_id))
        known = [dict(r) for r in self.db.execute(
            'SELECT id,display_name FROM merchant_groups ORDER BY display_name COLLATE NOCASE')]
        return {'id': group_id, 'revision': row['revision'], 'candidates': [
            {k: c.get(k) for k in ('id','canonical_name','alias','alias_type','country',
             'locality','address_freeform','brand_id','basic_category',
             'retrieval_features')} for c in candidates],
            'snapshot': snap, 'index_status': state, 'merchant_groups': known}

    def _evidence_fingerprint(self, group_id):
        evidence = [tuple(r) for r in self.db.execute('''SELECT evidence_id,description,location,
            source_file,source_row FROM evidence WHERE group_id=? ORDER BY evidence_id''',
            (group_id,))]
        return hashlib.sha256(json.dumps(evidence, ensure_ascii=False).encode()).hexdigest()

    @staticmethod
    def _snapshot(row, metadata, candidates, search=None, evidence=''):
        payload = {'group_id': row['id'], 'revision': row['revision'],
                   'evidence': evidence, 'metadata': metadata, 'search': search,
                   'candidates': [{key: c.get(key) for key in
                       ('id', 'canonical_name', 'alias', 'alias_type', 'country',
                        'locality', 'address_freeform', 'brand_id', 'basic_category',
                        'retrieval_features')} for c in candidates]}
        return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()

    @staticmethod
    def _validate_id(value):
        if not isinstance(value, str) or not value or len(value) > _MAX_ID:
            raise ValueError('Invalid review group identifier.')

    @staticmethod
    def _validate_search(value):
        if value is None:
            return None
        if not isinstance(value, str) or not value.strip() or len(value) > 200:
            raise ValueError('Merchant search must be 1-200 characters.')
        return value.strip()

    def decide(self, group_id, expected_revision, action, candidate_id=None, snapshot=None,
               merchant_name=None, merchant_group_id=None, search=None,
               acknowledge_replacement=False):
        self._validate_id(group_id)
        query = self._validate_search(search)
        if not isinstance(acknowledge_replacement, bool):
            raise ValueError('Replacement acknowledgement must be a boolean.')
        if not isinstance(action, str) or action not in {'confirm_candidate', 'missing_merchant', 'uncertain'}:
            raise ValueError('Invalid review action.')
        if not isinstance(expected_revision, int) or isinstance(expected_revision, bool):
            raise ValueError('Invalid revision.')
        if candidate_id is not None and (
                not isinstance(candidate_id, str) or len(candidate_id) > 256):
            raise ValueError('Invalid candidate identifier.')
        if snapshot is not None and (
                not isinstance(snapshot, str) or len(snapshot) != 64):
            raise ValueError('Invalid candidate snapshot.')
        self.db.execute('BEGIN IMMEDIATE')
        try:
            row = self.db.execute('SELECT * FROM groups WHERE id=?', (group_id,)).fetchone()
            if row is None:
                raise ValueError('Unknown review group.')
            if row['revision'] != expected_revision:
                raise ReviewConflict('Review group changed; reload options.')
            if row['revision'] > 0:
                confirmed_occurrences = (self.db.execute(
                    'SELECT count(*) FROM evidence WHERE group_id=?', (group_id,)
                ).fetchone()[0] if row['label_status'] == 'confirmed' else 0)
            else:
                confirmed_occurrences = self.db.execute('''SELECT count(*) FROM evidence
                    WHERE group_id=? AND label_status='confirmed' ''', (group_id,)).fetchone()[0]
            if confirmed_occurrences and not acknowledge_replacement:
                raise ValueError(
                    'This group has confirmed merchant labels; acknowledge replacing them before deciding.')
            selected_group = None
            if merchant_group_id is not None:
                self._validate_id(merchant_group_id)
                selected_group = self.db.execute(
                    'SELECT identity,display_name FROM merchant_groups WHERE id=?',
                    (merchant_group_id,)).fetchone()
                if not selected_group:
                    raise ValueError('Select an existing human-confirmed merchant group.')
            if action == 'uncertain':
                self.db.execute("UPDATE groups SET revision=revision+1,status='uncertain' WHERE id=?",
                                (group_id,))
                self.db.execute('''UPDATE groups SET label_status='pending',merchant_id='',
                    merchant_group_id='' WHERE id=?''', (group_id,))
                self.db.execute('DELETE FROM decisions WHERE group_id=?', (group_id,))
                self.db.commit()
                return {'revision': expected_revision + 1, 'status': 'uncertain'}
            index, _ = self._index()
            try:
                metadata = self._index_metadata(index)
                lookup_text = query or row['description']
                if index and len(lookup_text) > _MAX_QUERY_TEXT:
                    candidates = []
                    metadata = self._index_metadata(index)
                    index.close()
                    index = None
                    if action == 'confirm_candidate':
                        raise ReviewConflict('Merchant lookup text is too long; search by merchant name.')
                else:
                    candidates = index.candidates(lookup_text, row['country'], 10) if index else []
            except Exception:
                if index:
                    index.close()
                index = None
                metadata, candidates = {}, []
                if action == 'confirm_candidate':
                    raise ReviewConflict('Merchant index is unavailable; reload options.')
            finally:
                if index:
                    index.close()
            expected_snapshot = self._snapshot(row, metadata, candidates, query,
                                               self._evidence_fingerprint(group_id))
            if action == 'confirm_candidate':
                if not snapshot or snapshot != expected_snapshot:
                    raise ReviewConflict('Candidate options are stale; reload options.')
                selected = next((c for c in candidates if c['id'] == candidate_id), None)
                if selected is None:
                    raise ValueError('Candidate was not supplied by current options.')
                mid = selected['id']
                default_group = selected.get('brand_id') or mid
                name = selected['canonical_name']
                locality = selected.get('locality') or ''
                display_name = f"{name} — {locality}" if locality else name
            else:
                reuse_unlinked = bool(selected_group and
                                      selected_group['identity'].startswith('known:'))
                if reuse_unlinked:
                    name = selected_group['display_name']
                elif not isinstance(merchant_name, str) or not merchant_name.strip() or len(merchant_name) > _MAX_NAME:
                    raise ValueError('A merchant name is required for this merchant group.')
                else:
                    name = merchant_name.strip()
                mid = ''
                default_group = 'known:' + str(uuid.uuid4())
                display_name = name
            mgid = merchant_group_id or default_group
            if merchant_group_id:
                if action == 'missing_merchant' and reuse_unlinked:
                    name = selected_group['display_name']
                    display_name = selected_group['display_name']
            elif action == 'missing_merchant' and self.db.execute(
                    'SELECT 1 FROM merchant_groups WHERE display_name=? COLLATE NOCASE',
                    (name,)).fetchone():
                raise ValueError('Select the existing merchant group by name instead of creating a duplicate.')
            elif not merchant_group_id:
                self.db.execute('INSERT OR IGNORE INTO merchant_groups VALUES(?,?,?)',
                                (mgid, display_name, mid or mgid))
            if action == 'missing_merchant':
                self.db.execute('''UPDATE groups SET revision=revision+1,status='uncertain',
                    merchant_id='',merchant_group_id=?,label_status='pending' WHERE id=?''',
                    (mgid, group_id))
                self.db.execute('''INSERT OR REPLACE INTO decisions VALUES(?,?,?,?,?,?,?,?)''',
                    (group_id, action, '', name, '', mgid, expected_snapshot,
                     json.dumps(metadata, sort_keys=True)))
                self.db.commit()
                return {'revision': expected_revision + 1, 'status': 'uncertain',
                        'reason': 'known_merchant_unlinked', 'merchant_id': '',
                        'merchant_group_id': mgid}
            self.db.execute('''UPDATE groups SET revision=revision+1,status='confirmed',
                merchant_id=?,merchant_group_id=?,label_status='confirmed' WHERE id=?''',
                (mid, mgid, group_id))
            self.db.execute('''INSERT OR REPLACE INTO decisions VALUES(?,?,?,?,?,?,?,?)''',
                (group_id, action, candidate_id or '', name, mid, mgid, expected_snapshot,
                 json.dumps(metadata, sort_keys=True)))
            self.db.commit()
            return {'revision': expected_revision + 1, 'status': 'confirmed',
                    'merchant_id': mid, 'merchant_group_id': mgid}
        except Exception:
            if self.db.in_transaction:
                self.db.rollback()
            raise

    def export_csv(self):
        out = io.StringIO(newline='')
        writer = csv.DictWriter(out, fieldnames=REVIEW_FIELDS)
        writer.writeheader()
        rows = self.db.execute('''SELECT g.id AS group_id,g.country AS country,
            g.revision AS group_revision,
            g.label_status AS group_label_status,
            g.merchant_id AS group_merchant_id,g.merchant_group_id AS group_merchant_group_id,
            e.* FROM evidence e JOIN groups g ON g.id=e.group_id ORDER BY e.evidence_id''')
        for r in rows:
            if r['group_revision'] > 0:
                confirmed = r['group_label_status'] == 'confirmed'
                merchant_id = r['group_merchant_id']
                merchant_group_id = r['group_merchant_group_id']
            else:
                confirmed = r['label_status'] == 'confirmed'
                merchant_id = r['merchant_id']
                merchant_group_id = r['merchant_group_id']
            if merchant_id.startswith('missing:'):
                confirmed = False
            writer.writerow({'evidence_id': r['evidence_id'], 'country': r['country'],
                'description': r['description'], 'location': r['location'],
                'source_file': r['source_file'], 'source_row': r['source_row'],
                'merchant_id': merchant_id if confirmed else '',
                'merchant_group_id': merchant_group_id if confirmed else '',
                 'label_status': 'confirmed' if confirmed else 'pending',
                'category': r['category'], 'category_status': r['category_status']})
        return out.getvalue()
