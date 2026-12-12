"""Bounded, local categorization proposal jobs and grouped human review."""
import csv
from contextlib import contextmanager
import hashlib
import json
import os
import re
import sqlite3
import threading
import uuid
from pathlib import Path
from money.tabular import read_statement

from money import categorization, merchant_rules, merchant_matching, transfers
from money.schema import migrate

KINDS = ('expense', 'income', 'transfer', 'paypal_transfer', 'investment',
         'contribution', 'unreviewed')
_PROTOCOL_ERRORS = {
    'invalid_type_decision', 'invalid_category_decision',
    'invalid_category_probabilities',
}


class Conflict(ValueError):
    """A reviewed proposal or its transaction baseline changed."""


def _json(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'))


def _canonical(value):
    if value not in categorization.CATEGORIES:
        raise ValueError('Choose one of the canonical spending categories.')
    return value


def _country(value):
    if value is None:
        return None
    normalized = value.strip().casefold() if isinstance(value, str) else ''
    return ('CA' if normalized in ('ca', 'canada', 'can') else
            'JP' if normalized in ('jp', 'japan') else None)


def _ready(source, decision, baseline):
    category = decision.get('proposed_category')
    kind = decision.get('proposed_kind')
    if source == 'samples':
        return category in categorization.CATEGORIES
    if kind not in ('expense', 'income', 'transfer', 'paypal_transfer', 'investment', 'contribution'):
        return False
    return kind != 'expense' or category in categorization.CATEGORIES


class CategorizationJobs:
    """One bounded worker, with independent SQLite connections per operation."""
    def __init__(self, ledger_path, adapter=None, sample_labels_path=None,
                 merchant_index_path=None):
        self.path = str(ledger_path)
        self.adapter = adapter
        self.sample_labels_path = str(sample_labels_path) if sample_labels_path else None
        self.merchant_index_path = str(merchant_index_path) if merchant_index_path else None
        self._lock = threading.Lock()
        self._thread = None
        self._active_job_id = None
        self._stop = threading.Event()
        self._maintenance = False
        self._type_rule_previews = {}
        with self._db() as db:
            migrate(db)
            for row in db.execute("SELECT id,error FROM categorization_jobs WHERE status='running'").fetchall():
                if not self._owner_alive(row['error']):
                    db.execute("UPDATE categorization_jobs SET status='stopped',error='' WHERE id=?",
                               (row['id'],))

    @staticmethod
    def _owner_alive(owner):
        try:
            pid = int(owner)
            os.kill(pid, 0)
            return True
        except (TypeError, ValueError, ProcessLookupError):
            return False
        except PermissionError:
            return True

    @contextmanager
    def _db(self, connection=None):
        if connection is not None:
            yield connection
            return
        db = self._connect()
        try:
            yield db
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()

    def _connect(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        return db

    def close(self):
        with self._lock:
            self._stop.set()
            thread = self._thread
        if thread and thread.is_alive():
            thread.join(timeout=10)
        if self._active_job_id:
            with self._db() as db:
                db.execute("UPDATE categorization_jobs SET status='stopped',error='' WHERE id=? AND status='running'",
                           (self._active_job_id,))

    def info(self):
        with self._db() as db:
            rows = db.execute('''SELECT t.kind,t.category,coalesce(d.manual_override,0) manual_override,
                coalesce(d.status,'') classification_status FROM transactions t
                LEFT JOIN classification_decisions d ON d.transaction_id=t.id''').fetchall()
            proposals = db.execute("SELECT source,status,decision,baseline FROM categorization_proposals").fetchall()
            active = db.execute("SELECT * FROM categorization_jobs WHERE status='running' ORDER BY rowid DESC LIMIT 1").fetchone()
            samples = self._samples()
            sample_hash = (hashlib.sha256(Path(self.sample_labels_path).read_bytes()).hexdigest()
                           if samples is not None else None)
            sample_done = {r['evidence_id'] for r in db.execute(
                'SELECT evidence_id FROM sample_category_decisions WHERE source_hash=?',
                (sample_hash,)).fetchall()} if sample_hash else set()
        sources = {}
        for source, items in [('ledger', rows), ('samples', samples or [])]:
            summary = {'rows': len(items), 'eligible': 0, 'proposed': 0, 'exceptions': 0, 'accepted': 0}
            if source == 'ledger':
                summary['eligible'] = sum(not row['manual_override'] and
                                          row['category'] == 'Uncategorized'
                                          for row in items)
            else:
                summary['eligible'] = sum(row['evidence_id'] not in sample_done for row in items)
                summary['source_hash'] = sample_hash
            for row in proposals:
                if row['source'] != source:
                    continue
                if row['status'] == 'proposed':
                    decision = json.loads(row['decision'])
                    baseline = json.loads(row['baseline'])
                    if _ready(row['source'], decision, baseline):
                        summary['proposed'] += 1
                    else:
                        summary['exceptions'] += 1
                elif row['status'] == 'approved':
                    summary['accepted'] += 1
                elif row['status'] in ('skipped','stale'):
                    summary['exceptions'] += 1
            sources[source] = summary
        return {'categories': list(categorization.CATEGORIES), 'sources': sources,
                'model': getattr(self.adapter, 'model', 'local-model-unavailable'),
                'active_job': ({k: active[k] for k in active.keys() if k != 'error'}
                               if active else None),
                'versions': categorization.versions()}

    def quiesce(self, timeout=2.0):
        """Block new jobs and report whether the old worker actually exited."""
        with self._lock:
            self._maintenance = True
            self._stop.set()
            thread = self._thread
        if thread and thread.is_alive():
            thread.join(timeout=timeout)
        return thread is None or not thread.is_alive()

    def end_maintenance(self, restored=False):
        with self._lock:
            if restored and self._thread and self._thread.is_alive():
                raise RuntimeError('Cannot reopen categorization while its worker is alive.')
            if restored:
                self._active_job_id = None
                self._thread = None
                self._type_rule_previews.clear()
                with self._db() as db:
                    db.execute("UPDATE categorization_jobs SET status='stopped',error='' WHERE status='running'")
            self._maintenance = False

    def _samples(self):
        if not self.sample_labels_path:
            return None
        path = Path(self.sample_labels_path)
        if not path.is_file():
            return None
        if path.stat().st_size > 2_000_000:
            raise ValueError('Sample review CSV exceeds the local size limit.')
        with path.open(encoding='utf-8-sig', newline='') as f:
            reader = csv.DictReader(f)
            required = {'evidence_id','description','location','country'}
            if not reader.fieldnames or not required.issubset(reader.fieldnames):
                raise ValueError('Sample review CSV is missing categorization evidence fields.')
            if len(reader.fieldnames) != len(set(reader.fieldnames)):
                raise ValueError('Sample review CSV contains duplicate column names.')
            rows = []
            for row in reader:
                if len(rows) >= 10_000:
                    raise ValueError('Sample review CSV exceeds the row limit.')
                rows.append(row)
        seen = set()
        for row in rows:
            if (None in row or any(not isinstance(value, str) for value in row.values())
                    or not row.get('evidence_id') or row['evidence_id'] in seen
                    or len(row.get('evidence_id', '')) > 200
                    or row.get('country') not in ('CA', 'JP', '')
                    or not row.get('description', '').strip()
                    or len(row.get('description', '')) > 2000
                    or len(row.get('location', '')) > 500
                    or len(row.get('source_type', '')) > 100
                    or row.get('amount_direction', '') not in ('', 'outflow', 'inflow', 'zero', 'unknown')):
                raise ValueError('Sample review CSV has invalid evidence identifiers or evidence.')
            seen.add(row['evidence_id'])
        return rows

    def start(self, source='ledger', limit=1000):
        if source not in ('ledger','samples') or type(limit) is not int or not 1 <= limit <= 10000:
            raise ValueError('Invalid source or bounded job limit.')
        if source == 'samples' and self._samples() is None:
            raise ValueError('Prepared sample labels are unavailable.')
        with self._lock:
            if self._maintenance:
                raise ValueError('Categorization is paused for database maintenance.')
            if self._thread and self._thread.is_alive():
                raise ValueError('A categorization job is already running.')
            self._stop.clear()
            ident = uuid.uuid4().hex
            if source == 'ledger':
                with self._db() as db:
                    db.execute('BEGIN IMMEDIATE')
                    self._apply_confirmed_type_rules(db)
                    from money.paypal_native_review import apply_confirmed_rules
                    apply_confirmed_rules(db)
            items = self._ledger_items(limit) if source == 'ledger' else self._sample_items(limit)
            with self._db() as db:
                db.execute('BEGIN IMMEDIATE')
                for row in db.execute("SELECT id,error FROM categorization_jobs WHERE status='running'").fetchall():
                    if not self._owner_alive(row['error']):
                        db.execute("UPDATE categorization_jobs SET status='stopped',error='' WHERE id=?",
                                   (row['id'],))
                if db.execute("SELECT 1 FROM categorization_jobs WHERE status='running'").fetchone():
                    raise ValueError('A categorization job is already running.')
                db.execute('INSERT INTO categorization_jobs(id,source,status,total,error) VALUES(?,?,?,?,?)',
                           (ident,source,'running',len(items),str(os.getpid())))
            self._active_job_id = ident
            self._thread = threading.Thread(target=self._run, args=(ident,source,items), daemon=True, name='categorization-job')
            self._thread.start()
            return {'id': ident, 'status':'running', 'total':len(items)}

    def _ledger_items(self, limit):
        with self._db() as db:
            rows = db.execute('''SELECT t.*,coalesce(d.manual_override,0) manual_override,
                i.mapping,i.source,a.account_type FROM transactions t JOIN imports i ON i.id=t.import_id
                JOIN accounts a ON a.id=t.account_id
                LEFT JOIN classification_decisions d ON d.transaction_id=t.id
                WHERE coalesce(d.manual_override,0)=0 AND t.category='Uncategorized'
                  AND (t.type_rule_id IS NULL OR t.kind='expense')
                  AND NOT EXISTS (SELECT 1 FROM transfer_pairs p
                    WHERE p.debit_transaction_id=t.id OR p.credit_transaction_id=t.id)
                ORDER BY t.id LIMIT ?''',(limit,)).fetchall()
        output = [dict(r) for r in rows]
        by_import = {}
        for row in output:
            if row['import_id'] not in by_import:
                mapping = json.loads(row['mapping'])
                columns = self._source_columns(mapping)
                required = {columns['date'], columns['description'], columns['amount']}
                headers, source_rows = read_statement(row['source'].removeprefix('\ufeff'), required)
                by_import[row['import_id']] = {
                    source_row: dict(zip(headers, values)) for source_row, values in source_rows
                }
            raw = by_import[row['import_id']].get(row['source_row'], {})
            row.update(merchant_matching.ledger_context(raw))
        return output

    @staticmethod
    def _source_columns(mapping):
        """Return canonical source columns without rewriting retained import mappings."""
        if mapping.get('adapter') == 'paypal':
            return {'date': 'Date', 'description': 'Name', 'amount': 'Total'}
        return {key: mapping[key] for key in ('date', 'description', 'amount')}

    def _sample_items(self, limit):
        source_hash = hashlib.sha256(Path(self.sample_labels_path).read_bytes()).hexdigest()
        rows = self._samples() or []
        if hashlib.sha256(Path(self.sample_labels_path).read_bytes()).hexdigest() != source_hash:
            raise Conflict('Prepared sample source changed while loading; retry the review.')
        with self._db() as db:
            saved = db.execute('''SELECT source_hash FROM sample_category_decisions
                UNION SELECT json_extract(baseline,'$[0].source_hash')
                FROM categorization_proposals WHERE source='samples' ''').fetchall()
        if any(row['source_hash'] != source_hash for row in saved):
            raise ValueError('Prepared sample source changed; saved judgments were preserved and cannot be reused.')
        return [dict(source_hash=source_hash, **r) for r in rows[:limit]]

    @staticmethod
    def _group_key(item, source):
        mapping = json.loads(item.get('mapping') or '{}') if source == 'ledger' else {}
        evidence = {'description': item['description'], 'location': item.get('location',''),
                    **({'details': item['details']} if item.get('details') else {}),
                    'country': _country(item.get('country') or mapping.get('country')),
                    'account': item.get('account','') if source == 'ledger' else '',
                    'institution': mapping.get('institution',''),
                    'source_type': item.get('source_type',''),
                    'amount_direction': item.get('amount_direction','')}
        if source == 'ledger':
            direction = ('outflow' if item.get('amount_cents', 0) < 0 else
                         'inflow' if item.get('amount_cents', 0) > 0 else 'zero')
            evidence.update(kind=item.get('kind'),
                            kind_confirmed=bool(item.get('manual_override')
                                                or item.get('type_rule_id')),
                            amount_direction=direction)
        return hashlib.sha256(_json(evidence).encode()).hexdigest(), evidence

    def _run(self, ident, source, items):
        completed = proposed = exceptions = 0
        offline = False
        def record_skipped(member_count, db=None):
            nonlocal completed
            completed += member_count
            if self._stop.is_set():
                return
            if db is not None:
                db.execute('UPDATE categorization_jobs SET completed=? WHERE id=?',
                           (completed, ident))
            else:
                with self._db() as progress_db:
                    progress_db.execute(
                        'UPDATE categorization_jobs SET completed=? WHERE id=?',
                        (completed, ident))
        try:
            groups = {}
            for item in items:
                key, evidence = self._group_key(item, source)
                group = groups.setdefault(key, {'evidence': evidence, 'items': []})
                group['items'].append(item)
            for key, group in groups.items():
                if self._stop.is_set():
                    break
                context_evidence = dict(group['evidence'])
                with self._db() as db:
                    prior = db.execute('''SELECT status,baseline FROM categorization_proposals
                        WHERE source=? AND group_key=?''',(source,key)).fetchone()
                if prior and prior['status'] in ('approved','skipped'):
                    if source == 'samples':
                        record_skipped(len(group['items']))
                        continue
                    prior_ids = {entry['id'] for entry in json.loads(prior['baseline'])}
                    current_ids = {member['id'] for member in group['items']}
                    if current_ids.issubset(prior_ids):
                        record_skipped(len(group['items']))
                        continue
                evidence = {k:v for k,v in context_evidence.items()
                            if k not in ('account','institution','source_type')}
                members = group['items']
                baseline = [{'id':m['id'],'review_version':m['review_version'],'kind':m['kind'],'category':m['category']} for m in members] if source=='ledger' else [{'evidence_id':m['evidence_id'],'source_hash':m['source_hash']} for m in members]
                if source == 'ledger':
                    known = self._confirmed_rule(context_evidence, members[0])
                    if known and self._apply_confirmed_members(members, known):
                        self._mark_auto_proposal(source,key,evidence,decision={'proposed_kind':'expense',
                            'proposed_category':known['category'],'reason':'confirmed_category_rule'},
                            baseline=baseline)
                        record_skipped(len(members))
                        continue
                else:
                    with self._db() as rule_db:
                        known=self._confirmed_sample_rule(context_evidence,members[0],rule_db)
                    if known and self._apply_sample_members(members,known):
                        self._mark_auto_proposal(source,key,evidence,decision={
                            'proposed_category':known['category'],'reason':'confirmed_category_rule'},
                            baseline=baseline)
                        record_skipped(len(members))
                        continue
                if source == 'ledger':
                    tx = members[0]
                    direction = 'outflow' if tx['amount_cents'] < 0 else 'inflow' if tx['amount_cents'] > 0 else 'zero'
                    rule_db = self._connect()
                    try:
                        rule = merchant_rules.resolve(rule_db, tx['description'], account=tx['account'], institution=json.loads(tx['mapping']).get('institution',''), details=tx.get('details',''))
                    finally:
                        rule_db.close()
                    evidence.update(kind=tx['kind'],
                                    kind_confirmed=bool(tx['manual_override']
                                                        or tx.get('type_rule_id')),
                                    amount_direction=direction)
                    if tx.get('source_type'):
                        evidence['source_type'] = tx['source_type'][:100]
                else:
                    rule = None
                    evidence.update(kind='unreviewed',
                                    kind_confirmed=False,
                                    amount_direction=members[0].get('amount_direction') or 'unknown')
                    if members[0].get('source_type'):
                        evidence['source_type'] = members[0]['source_type'][:100]
                allow_bank_paypal = source == 'ledger' and members[0].get('account_type') == 'regular'
                cache_material = {'evidence': evidence, 'context': context_evidence,
                                   'bank_paypal_eligible': allow_bank_paypal,
                                  'rule':rule, 'versions': categorization.versions(),
                                  'model':getattr(self.adapter,'model','offline')}
                if source == 'samples':
                    cache_material['source_hash'] = members[0]['source_hash']
                cache_key = hashlib.sha256(_json(cache_material).encode()).hexdigest()
                with self._db() as db:
                    cached = db.execute('SELECT decision FROM categorization_cache WHERE cache_key=?',(cache_key,)).fetchone()
                    if cached and json.loads(cached[0]).get('reason') in _PROTOCOL_ERRORS:
                        db.execute('DELETE FROM categorization_cache WHERE cache_key=?', (cache_key,))
                        cached = None
                if cached:
                    decision = json.loads(cached[0])
                else:
                    decision = categorization.propose(evidence, adapter=self.adapter, rule=rule,
                        allow_bank_paypal=allow_bank_paypal)
                    if self._stop.is_set():
                        return
                    if decision.get('reason') not in _PROTOCOL_ERRORS | {'model_unavailable'}:
                        with self._lock:
                            if self._stop.is_set():
                                return
                            with self._db() as db:
                                db.execute('INSERT OR IGNORE INTO categorization_cache(cache_key,decision) VALUES(?,?)',(cache_key,_json(decision)))
                if self._stop.is_set():
                    return
                with self._lock:
                    if self._stop.is_set():
                        return
                    with self._db() as db:
                        db.execute('BEGIN IMMEDIATE')
                        if source == 'ledger':
                            fresh = all(db.execute('''SELECT 1 FROM transactions t LEFT JOIN
                                classification_decisions d ON d.transaction_id=t.id WHERE t.id=?
                                AND t.review_version=? AND t.kind=? AND t.category=?
                                AND coalesce(d.manual_override,0)=0''',
                                (m['id'],m['review_version'],m['kind'],m['category'])).fetchone()
                                for m in members)
                            if not fresh:
                                record_skipped(len(members), db)
                                continue
                        else:
                            current_hash = hashlib.sha256(
                                Path(self.sample_labels_path).read_bytes()).hexdigest()
                            if any(item['source_hash'] != current_hash for item in members):
                                record_skipped(len(members), db)
                                continue
                            if any(db.execute('''SELECT 1 FROM sample_category_decisions
                                WHERE evidence_id=? AND source_hash=?''',
                                (item['evidence_id'], current_hash)).fetchone()
                                   for item in members):
                                record_skipped(len(members), db)
                                continue
                        db.execute('''INSERT INTO categorization_proposals(source,group_key,evidence,decision,baseline,status)
                            VALUES(?,?,?,?,?,'proposed') ON CONFLICT(source,group_key) DO UPDATE SET
                            revision=categorization_proposals.revision+1,evidence=excluded.evidence,
                            decision=excluded.decision,baseline=excluded.baseline,status='proposed' ''',
                            (source,key,_json(evidence),_json(decision),_json(baseline)))
                completed += len(members)
                ready = _ready(source, decision, baseline)
                proposed += ready
                exceptions += not ready
                with self._lock:
                    if self._stop.is_set():
                        return
                    with self._db() as db:
                        db.execute('UPDATE categorization_jobs SET completed=?,proposed=?,exceptions=? WHERE id=?',(completed,int(proposed),int(exceptions),ident))
                if decision.get('reason') == 'model_unavailable':
                    offline = True
                    break
            if not self._stop.is_set():
                status = 'failed' if offline else 'complete'
                with self._lock:
                    if self._stop.is_set():
                        return
                    with self._db() as db:
                        db.execute('UPDATE categorization_jobs SET status=?,error=? WHERE id=?',
                                   (status,'Local model unavailable; remaining groups were not processed.'
                                    if offline else '',ident))
        except Exception:
            if not self._stop.is_set():
                with self._lock:
                    if not self._stop.is_set():
                        with self._db() as db:
                            db.execute("UPDATE categorization_jobs SET status='failed',error='Categorization job failed.' WHERE id=?",(ident,))

    def job(self, job_id):
        with self._db() as db:
            row = db.execute('SELECT * FROM categorization_jobs WHERE id=?',(job_id,)).fetchone()
        if not row:
            raise ValueError('Job not found.')
        result = dict(row)
        if result['status'] == 'running':
            result['error'] = ''
        return result

    def groups(self, source='ledger', status='proposed', offset=0, limit=20):
        if source not in ('ledger','samples') or status not in ('pending','proposed','exceptions','all','approved','skipped','stale') or type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 100:
            raise ValueError('Invalid group query.')
        where = "source=?"
        parameters = [source]
        if status == 'pending':
            where += " AND status='proposed'"
        elif status in ('proposed', 'exceptions'):
            where += " AND status='proposed'"
        elif status != 'all':
            where += ' AND status=?'
            parameters.append(status)
        with self._db() as db:
            total=db.execute(f'SELECT count(*) FROM categorization_proposals WHERE {where}',parameters).fetchone()[0]
            rows=db.execute(f'SELECT * FROM categorization_proposals WHERE {where} ORDER BY id',
                            parameters).fetchall() if status in ('proposed', 'exceptions') else db.execute(
                                f'SELECT * FROM categorization_proposals WHERE {where} ORDER BY id LIMIT ? OFFSET ?',
                                parameters+[limit,offset]).fetchall()
        output=[]
        for r in rows:
            evidence=json.loads(r['evidence']); decision=json.loads(r['decision']); baseline=json.loads(r['baseline'])
            ready = _ready(source, decision, baseline)
            if status == 'proposed' and not ready or status == 'exceptions' and ready:
                continue
            match = self._merchant_metadata(source, evidence, baseline)
            output.append({'id':r['group_key'],'revision':r['revision'],'description':evidence['description'],'location':evidence.get('location',''),'country':evidence.get('country'),'occurrences':len(baseline),'kind':decision.get('proposed_kind') or (baseline[0].get('kind') if source=='ledger' and baseline else None),'proposed_kind':decision.get('proposed_kind'),'proposed_category':decision.get('proposed_category'),'category_scores':decision.get('category_scores'),'reason':decision.get('reason'),'status':r['status'],'provenance':decision.get('provenance',{}),'merchant_match':match,'variants':self._variants(source, evidence, baseline)})
        if status in ('proposed', 'exceptions'):
            total = len(output)
            output = output[offset:offset + limit]
        return {'groups':output,'total':total,'counts':self.info()['sources'][source]}

    def group_transactions(self, group_id, revision, offset=0, limit=20):
        """Read only the immutable purchases in this ledger proposal's baseline."""
        if (not isinstance(group_id, str) or len(group_id) != 64
                or any(char not in '0123456789abcdef' for char in group_id)
                or type(revision) is not int or not 1 <= revision <= 2**53 - 1
                or type(offset) is not int or not 0 <= offset <= 1_000_000
                or type(limit) is not int or not 1 <= limit <= 100):
            raise ValueError('Invalid review transaction query.')
        with self._db() as db:
            # Revision, membership and page must share the same read snapshot.
            db.execute('BEGIN')
            proposal = db.execute('''SELECT revision,baseline FROM categorization_proposals
                WHERE source='ledger' AND group_key=?''', (group_id,)).fetchone()
            if proposal is None:
                raise ValueError('Ledger review group not found.')
            if proposal['revision'] != revision:
                raise Conflict('Review group changed. Reload the queue before inspecting purchases.')
            baseline = proposal['baseline']
            membership = '''FROM transactions t JOIN json_each(?) member
                ON t.id=json_extract(member.value,'$.id')'''
            total = db.execute('SELECT count(*) ' + membership, (baseline,)).fetchone()[0]
            if total != len(json.loads(baseline)):
                raise Conflict('Review purchases changed. Reload the queue before inspecting purchases.')
            rows = db.execute('''SELECT t.id,t.import_id,t.source_row,t.date,
                t.amount_cents,t.account,t.description,t.category,t.kind,t.review_version,
                coalesce((SELECT d.manual_override FROM classification_decisions d
                    WHERE d.transaction_id=t.id),0) manual_override,
                (SELECT n.currency FROM paypal_native_events n WHERE n.cad_transaction_id=t.id) native_currency,
                (SELECT n.amount_minor FROM paypal_native_events n WHERE n.cad_transaction_id=t.id) native_amount_minor,
                (SELECT n.precision FROM paypal_native_events n WHERE n.cad_transaction_id=t.id) native_precision,
                (SELECT n.cad_authority FROM paypal_native_events n WHERE n.cad_transaction_id=t.id) cad_authority ''' + membership +
                ' ORDER BY t.date DESC,t.id DESC LIMIT ? OFFSET ?',
                (baseline, limit, offset)).fetchall()
        return {'group_id': group_id, 'revision': revision, 'offset': offset,
                'total': total, 'transactions': [
                    self._with_native(dict(row, manual_override=bool(row['manual_override'])))
                    for row in rows]}

    @staticmethod
    def _with_native(row):
        native = {key: row.pop(key) for key in ('native_currency', 'native_amount_minor',
                                                'native_precision', 'cad_authority')}
        if native['native_currency'] is not None:
            row['native'] = {'currency': native['native_currency'], 'amount_minor': native['native_amount_minor'],
                             'precision': native['native_precision'], 'cad_authority': native['cad_authority']}
        return row

    def transaction_category(self, transaction_id):
        if type(transaction_id) is not int or not 1 <= transaction_id <= 2**53 - 1:
            raise ValueError('Provide one positive safe transaction ID.')
        with self._db() as db:
            row = db.execute('''SELECT t.id transaction_id,t.category,t.kind,t.review_version,
                coalesce(d.manual_override,0) manual_override,d.category_provenance
                FROM transactions t LEFT JOIN classification_decisions d ON d.transaction_id=t.id
                WHERE t.id=?''', (transaction_id,)).fetchone()
        if row is None:
            raise ValueError('Transaction not found.')
        result = dict(row)
        try:
            provenance = json.loads(result.pop('category_provenance') or '{}')
        except (ValueError, TypeError):
            provenance = None
        operation_id = provenance.get('operation_id') if isinstance(provenance, dict) else None
        result['operation_id'] = operation_id if (
            isinstance(operation_id, str) and re.fullmatch('[0-9a-f]{32}', operation_id)
            and provenance.get('operation') == 'review_transaction_category'
            and provenance.get('approval') == 'explicit_user'
            and provenance.get('transaction_id') == transaction_id
        ) else None
        result['manual_override'] = bool(result['manual_override'])
        return result

    def save_transaction_category(self, group_id, revision, transaction_id,
                                  review_version, category, operation_id):
        if (not isinstance(group_id, str) or not re.fullmatch('[0-9a-f]{64}', group_id)
                or not isinstance(operation_id, str)
                or not re.fullmatch('[0-9a-f]{32}', operation_id)
                or type(revision) is not int or not 1 <= revision <= 2**53 - 1
                or type(transaction_id) is not int or not 1 <= transaction_id <= 2**53 - 1
                or type(review_version) is not int or not 0 <= review_version <= 2**53 - 1):
            raise ValueError('Invalid transaction category save.')
        category = _canonical(category)
        with self._db() as db:
            db.execute('BEGIN IMMEDIATE')
            if db.execute('''SELECT 1 FROM classification_decisions
                WHERE CASE WHEN json_valid(category_provenance) THEN
                    json_extract(category_provenance,'$.operation')='review_transaction_category'
                    AND json_extract(category_provenance,'$.operation_id')=?
                    ELSE 0 END''',
                (operation_id,)).fetchone():
                raise Conflict('This category save was already applied. Load the saved transaction.')
            proposal = db.execute('''SELECT * FROM categorization_proposals
                WHERE source='ledger' AND group_key=? AND status='proposed' ''',
                (group_id,)).fetchone()
            if proposal is None or proposal['revision'] != revision:
                raise Conflict('Proposal changed; reload review groups.')
            baseline = json.loads(proposal['baseline'])
            fresh = []
            for item in baseline:
                if db.execute('''SELECT 1 FROM transactions t LEFT JOIN
                    classification_decisions d ON d.transaction_id=t.id
                    WHERE t.id=? AND t.review_version=? AND t.kind=? AND t.category=?
                    AND coalesce(d.manual_override,0)=0''',
                    (item['id'], item['review_version'], item['kind'], item['category'])).fetchone():
                    fresh.append(item)
            target = next((item for item in fresh if item['id'] == transaction_id), None)
            if target is None or target['review_version'] != review_version:
                raise Conflict('Transaction changed; reload review purchases.')
            remaining = [item for item in fresh if item['id'] != transaction_id]
            db.execute('''UPDATE transactions SET category=?,review_version=review_version+1
                WHERE id=?''', (category, transaction_id))
            provenance = _json({
                'operation': 'review_transaction_category', 'approval': 'explicit_user',
                'operation_id': operation_id, 'transaction_id': transaction_id,
                'group_id': group_id, 'group_revision': revision,
                'review_version': review_version + 1,
                'decision': json.loads(proposal['decision']),
            })
            from money.normalization import NORMALIZATION_VERSION
            db.execute('''INSERT INTO classification_decisions
                (transaction_id,status,category,category_provenance,normalization_version,
                 rules_version,category_set_version,manual_override)
                VALUES(?,'accepted',?, ?,?,'user-rules-v1',?,1)
                ON CONFLICT(transaction_id) DO UPDATE SET status='accepted',
                category=excluded.category,category_confidence=NULL,
                category_provenance=excluded.category_provenance,manual_override=1,
                updated_at=CURRENT_TIMESTAMP''',
                (transaction_id, category, provenance, NORMALIZATION_VERSION,
                 categorization.CATEGORY_SET_VERSION))
            if remaining:
                db.execute('''UPDATE categorization_proposals SET baseline=?,revision=revision+1
                    WHERE id=?''', (_json(remaining), proposal['id']))
            else:
                db.execute('DELETE FROM categorization_proposals WHERE id=?', (proposal['id'],))
        return {'transaction_id': transaction_id, 'category': category, 'kind': target['kind'],
                'review_version': review_version + 1, 'manual_override': True,
                'operation_id': operation_id, 'group_id': group_id,
                'group_revision': revision + 1, 'remaining': len(remaining)}

    def approve(self, source, selections, remember_exact=False, *, learn=False,
                match_scope='exact', exclude_groups=None):
        if (source not in ('ledger','samples') or type(remember_exact) is not bool
                or type(learn) is not bool or match_scope not in ('exact','branches')
                or not isinstance(selections,list) or not selections):
            raise ValueError('Invalid approval request.')
        if len(selections) > 100:
            raise ValueError('Select at most 100 groups per approval batch.')
        if source=='samples' and remember_exact:
            raise ValueError('Sample judgments cannot create reusable ledger exact-description rules.')
        exclude_groups = exclude_groups or []
        if not isinstance(exclude_groups, list) or len(exclude_groups)>1000 or any(
                not isinstance(item,dict) or set(item)!={'group_id','revision'}
                or not isinstance(item['group_id'],str) or type(item['revision']) is not int
                for item in exclude_groups):
            raise ValueError('Excluded groups must include group_id and revision.')
        ids = [selection.get('group_id') if isinstance(selection, dict) else None
               for selection in selections]
        if any(not isinstance(value, str) for value in ids) or len(set(ids)) != len(ids):
            raise ValueError('Select distinct valid group identifiers.')
        exclude_ids={item['group_id'] for item in exclude_groups}
        if len(exclude_ids)!=len(exclude_groups):
            raise ValueError('Excluded groups must be distinct.')
        if set(ids) & exclude_ids:
            raise ValueError('Selected groups cannot be excluded from automatic review.')
        prepared_places = self._prepare_approval_places(source, selections, match_scope)
        with self._db() as db:
            db.execute('BEGIN IMMEDIATE')
            chosen=[]
            approved_transfer_ids=[]
            approved_paypal_transfer_ids=[]
            for selection in selections:
                if type(selection.get('revision')) is not int:
                    raise ValueError('Proposal revision must be an integer.')
                row=db.execute("SELECT * FROM categorization_proposals WHERE source=? AND group_key=? AND status='proposed'",(source,selection['group_id'])).fetchone()
                if not row or row['revision'] != selection.get('revision'): raise Conflict('Proposal changed; reload review groups.')
                decision=json.loads(row['decision']); baseline=json.loads(row['baseline'])
                kind=selection.get('kind',decision.get('proposed_kind'))
                category=selection.get('category',decision.get('proposed_category'))
                if source == 'samples':
                    if 'kind' in selection:
                        raise ValueError('Sample type annotations are not supported.')
                    kind = None
                if kind is not None and kind not in KINDS: raise ValueError('Invalid kind.')
                if kind == 'unreviewed':
                    raise ValueError('Choose a resolved transaction type before approval.')
                if source == 'ledger' and kind is None:
                    raise ValueError('Choose or confirm a transaction type before approval.')
                if kind == 'expense' and category is None: raise ValueError('Choose a canonical category for an expense.')
                if category is not None: category=_canonical(category)
                if source == 'samples' and category is None:
                    raise ValueError('Choose a canonical category for a sample judgment.')
                if source == 'ledger' and kind not in ('expense', 'transfer'): category=None
                if source == 'ledger' and kind == 'transfer' and category is None:
                    category = 'Other'
                if source == 'ledger' and kind == 'paypal_transfer' and category is None:
                    category = 'Other'
                if source=='ledger':
                    for item in baseline:
                        stored_kind = ('expense' if kind in ('transfer', 'paypal_transfer')
                                       else kind or item['kind'])
                        cur=db.execute('''UPDATE transactions SET kind=?,category=?,review_version=review_version+1
                            WHERE id=? AND review_version=? AND kind=? AND category=?''',
                            (stored_kind,category or 'Uncategorized',item['id'],item['review_version'],item['kind'],item['category']))
                        if cur.rowcount != 1: raise Conflict('Transaction changed; no selected groups were approved.')
                        if kind is not None:
                            transfers.classify(db, item['id'], transfer=kind == 'transfer',
                                                category=category or 'Uncategorized',
                                                defer_pairing=kind == 'transfer')
                            if kind == 'transfer':
                                approved_transfer_ids.append(item['id'])
                            elif kind == 'paypal_transfer':
                                db.execute('''UPDATE transactions SET paypal_transfer_intent=1,
                                    category=? WHERE id=?''', (category or 'Other', item['id']))
                                approved_paypal_transfer_ids.append(item['id'])
                            else:
                                db.execute('UPDATE transactions SET paypal_transfer_intent=0 WHERE id=?',
                                           (item['id'],))
                        category_value = category or 'Uncategorized'
                        provenance = _json({
                            'decision': decision,
                            'approval': 'explicit_user',
                            'cache_key': None,
                        })
                        existing = db.execute(
                            'SELECT 1 FROM classification_decisions WHERE transaction_id=?',
                            (item['id'],)).fetchone()
                        if existing:
                            db.execute('''UPDATE classification_decisions SET status='accepted',
                                category=?,category_confidence=NULL,category_provenance=?,
                                manual_override=1,updated_at=CURRENT_TIMESTAMP
                                WHERE transaction_id=?''',
                                (category_value, provenance, item['id']))
                        else:
                            from money.normalization import NORMALIZATION_VERSION
                            db.execute('''INSERT INTO classification_decisions
                                (transaction_id,status,category,category_provenance,
                                 normalization_version,rules_version,category_set_version,
                                 manual_override)
                                VALUES(?,'accepted',?, ?,?,'user-rules-v1',?,1)''',
                                (item['id'], category_value, provenance,
                                 NORMALIZATION_VERSION,
                                 categorization.CATEGORY_SET_VERSION))
                    if remember_exact and category and kind == 'expense':
                        tx = db.execute('SELECT description,account,import_id,amount_cents FROM transactions WHERE id=?',
                                        (baseline[0]['id'],)).fetchone()
                        mapping = db.execute('SELECT mapping FROM imports WHERE id=?',
                                             (tx['import_id'],)).fetchone()
                        institution = json.loads(mapping['mapping']).get('institution', '')
                        if remember_exact:
                            merchant_rules.save_rule(db, scope='exact_description',
                                value=tx['description'], category=category, account=tx['account'],
                                institution=institution)
                    if learn and category and kind in ('expense', 'transfer'):
                        tx = db.execute('SELECT description,account,import_id,amount_cents FROM transactions WHERE id=?',
                                        (baseline[0]['id'],)).fetchone()
                        mapping = db.execute('SELECT mapping FROM imports WHERE id=?',
                                             (tx['import_id'],)).fetchone()
                        institution = json.loads(mapping['mapping']).get('institution', '')
                        self._learn_category(db, source, row, tx, institution, category,
                                              match_scope=match_scope)
                    if learn and kind in ('expense', 'income', 'transfer', 'paypal_transfer',
                                          'investment', 'contribution'):
                        tx = db.execute('SELECT description,account,import_id,amount_cents FROM transactions WHERE id=?',
                                        (baseline[0]['id'],)).fetchone()
                        mapping = db.execute('SELECT mapping FROM imports WHERE id=?',
                                             (tx['import_id'],)).fetchone()
                        transfers.remember_type(db, tx['description'], tx['account'],
                            json.loads(mapping['mapping']).get('institution', ''), kind,
                            match_scope=match_scope,
                            source_type=baseline[0].get('source_type', ''),
                            direction_scope=('outflow' if tx['amount_cents'] < 0 else
                                             'inflow' if tx['amount_cents'] > 0 else 'zero'),
                            country=_country(baseline[0].get('country')) or '')
                else:
                    current_hash = hashlib.sha256(Path(self.sample_labels_path).read_bytes()).hexdigest()
                    if any(item['source_hash'] != current_hash for item in baseline):
                        raise Conflict('Prepared sample source changed; reload the sample review.')
                    for item in baseline:
                        db.execute('INSERT INTO sample_category_decisions VALUES(?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(evidence_id) DO UPDATE SET source_hash=excluded.source_hash,category=excluded.category,judgment=excluded.judgment,updated_at=CURRENT_TIMESTAMP',(item['evidence_id'],item['source_hash'],category or 'Uncategorized',_json({'source':'explicit_user','kind':kind,'category':category})))
                    if learn:
                        self._learn_sample_category(db,row,baseline,category,
                                                    match_scope=match_scope)
                chosen.append(row['id'])
            if approved_transfer_ids:
                transfers.reconcile(db, approved_transfer_ids)
            if approved_paypal_transfer_ids:
                from money.ledger import Ledger
                Ledger.reconcile_paypal_funding(db)
            db.executemany("UPDATE categorization_proposals SET status='approved' WHERE id=?",[(i,) for i in chosen])
            confirmed = [selection['group_id'] for selection in selections]
            excluded=[]
            excluded_transaction_ids = set()
            for item in exclude_groups:
                pending_row=db.execute('''SELECT revision,baseline FROM categorization_proposals
                    WHERE source=? AND group_key=? AND status='proposed' ''',
                    (source,item['group_id'])).fetchone()
                if not pending_row or pending_row['revision']!=item['revision']:
                    raise Conflict('Excluded proposal changed; reload review groups.')
                excluded.append(item['group_id'])
                excluded_transaction_ids.update(
                    member['id'] for member in json.loads(pending_row['baseline']))
            if source == 'ledger':
                self._apply_confirmed_type_rules(
                    db, places_proofs=prepared_places,
                    exclude_transaction_ids=excluded_transaction_ids)
            applied, applied_ids = self._rescan_confirmed(
                db, source, excluded, places_proofs=prepared_places)
            remaining = db.execute("SELECT count(*) FROM categorization_proposals WHERE source=? AND status='proposed'", (source,)).fetchone()[0]
        return {'approved':len(chosen),'groups':chosen,'confirmed_group_ids':confirmed,
                'auto_applied':applied,'auto_applied_group_ids':applied_ids,
                'remaining_pending':remaining}

    def _prepare_approval_places(self, source, selections, match_scope):
        """Resolve bounded place evidence before approval opens its write transaction."""
        if not self.merchant_index_path or match_scope != 'branches':
            return {}
        prepared={}
        if source == 'samples':
            samples=self._samples() or []
            sample_hash=hashlib.sha256(Path(self.sample_labels_path).read_bytes()).hexdigest()
            by_id={item['evidence_id']:item for item in samples}
            with self._db() as db:
                selected=[]
                for selection in selections:
                    proposal=db.execute('''SELECT evidence,baseline FROM categorization_proposals
                      WHERE source='samples' AND group_key=? AND revision=? AND status='proposed' ''',
                      (selection['group_id'],selection['revision'])).fetchone()
                    if not proposal: continue
                    evidence=json.loads(proposal['evidence'])
                    baseline=json.loads(proposal['baseline'])
                    item=by_id.get(baseline[0].get('evidence_id')) if baseline else None
                    if item and baseline[0].get('source_hash')==sample_hash:
                        selected.append(item)
                pending=db.execute("SELECT baseline FROM categorization_proposals WHERE source='samples' AND status='proposed'").fetchall()
            candidates=[]
            for proposal in pending:
                for item in json.loads(proposal['baseline']):
                    sample=by_id.get(item.get('evidence_id'))
                    if sample and item.get('source_hash')==sample_hash:
                        candidates.append(sample)
        else:
            items=self._ledger_items(1000)
            by_id={item['id']:item for item in items}
            with self._db() as db:
                selected=[]
                for selection in selections:
                    proposal=db.execute('''SELECT baseline FROM categorization_proposals
                      WHERE source='ledger' AND group_key=? AND revision=? AND status='proposed' ''',
                      (selection['group_id'],selection['revision'])).fetchone()
                    if not proposal: continue
                    baseline=json.loads(proposal['baseline'])
                    item=by_id.get(baseline[0].get('id')) if baseline else None
                    if item: selected.append(item)
                pending=db.execute("SELECT baseline FROM categorization_proposals WHERE source='ledger' AND status='proposed'").fetchall()
            candidates=[]
            for proposal in pending:
                for member in json.loads(proposal['baseline']):
                    item=by_id.get(member.get('id'))
                    if item: candidates.append(item)
        operations=0
        for anchor in selected:
            anchor_core=merchant_matching.core(anchor['description'],anchor.get('location',''))
            if not anchor_core: continue
            anchor_country=_country(anchor.get('country')) or ''
            if source=='ledger':
                anchor_mapping=json.loads(anchor.get('mapping') or '{}')
                anchor_account=anchor.get('account','')
                anchor_institution=anchor_mapping.get('institution','')
                anchor_direction=('outflow' if anchor.get('amount_cents',0)<0 else
                                  'inflow' if anchor.get('amount_cents',0)>0 else 'zero')
                anchor_type=anchor.get('source_type','')
            else:
                anchor_account=anchor_institution=''
                anchor_direction=anchor.get('amount_direction') or 'unknown'
                anchor_type=anchor.get('source_type','')
            for candidate in candidates:
                candidate_core=merchant_matching.core(
                    candidate['description'],candidate.get('location',''))
                if not merchant_matching.branch_match(anchor_core,candidate_core):
                    continue
                if source=='ledger':
                    mapping=json.loads(candidate.get('mapping') or '{}')
                    direction=('outflow' if candidate.get('amount_cents',0)<0 else
                               'inflow' if candidate.get('amount_cents',0)>0 else 'zero')
                    if (candidate.get('account','')!=anchor_account
                            or mapping.get('institution','')!=anchor_institution
                            or (_country(candidate.get('country')) or '')!=anchor_country
                            or direction!=anchor_direction
                            or candidate.get('source_type','')!=anchor_type):
                        continue
                elif ((_country(candidate.get('country')) or '')!=anchor_country
                      or (candidate.get('amount_direction') or 'unknown')!=anchor_direction
                      or candidate.get('source_type','')!=anchor_type):
                    continue
                if operations >= 1000:
                    return prepared
                from money.merchant_index import corroborate_branch
                proof=corroborate_branch(self.merchant_index_path,anchor_core,candidate_core,
                                         candidate.get('location',''),anchor_country)
                if source=='samples':
                    proof['rule_revision']=1
                key=merchant_matching.branch_proof_key(
                    anchor_core,candidate_core,account=anchor_account,
                    institution=anchor_institution,country=anchor_country,
                    direction=anchor_direction,source_type=anchor_type,
                    location=candidate.get('location',''))
                prepared[key]=proof
                prepared.setdefault(anchor_core,proof)
                operations+=1
        return prepared

    def _prepare_rule_change_places(self, source, rule_id, revision, action, match_scope):
        if not self.merchant_index_path or action == 'delete':
            return {}
        with self._db() as db:
            rule=db.execute('SELECT * FROM confirmed_category_rules WHERE id=? AND source=?',
                            (rule_id,source)).fetchone()
            if not rule or rule['revision'] != revision:
                return {}
            proposals=db.execute('''SELECT evidence,baseline FROM categorization_proposals
              WHERE source=? AND status='proposed' ''',(source,)).fetchall()
        effective_scope=match_scope if action=='update_scope' else rule['match_scope']
        if effective_scope != 'branches':
            return {}
        if source=='samples':
            sample_hash=(hashlib.sha256(Path(self.sample_labels_path).read_bytes()).hexdigest()
                         if self.sample_labels_path and Path(self.sample_labels_path).is_file() else '')
            by_id={item['evidence_id']:item for item in (self._samples() or [])}
            candidates=[]
            for proposal in proposals:
                for baseline in json.loads(proposal['baseline']):
                    item=by_id.get(baseline.get('evidence_id'))
                    if item and baseline.get('source_hash')==sample_hash==rule['source_hash']:
                        candidates.append(item)
            anchor=rule['core']
            country=rule['country_scope']
            direction=rule['direction_scope']
            source_type=rule['source_type_scope']
            account=institution=''
        else:
            items=self._ledger_items(1000)
            by_id={item['id']:item for item in items}
            candidates=[]
            for proposal in proposals:
                for baseline in json.loads(proposal['baseline']):
                    item=by_id.get(baseline.get('id'))
                    if item: candidates.append(item)
            anchor=rule['core']
            country=rule['country_scope']
            direction=rule['direction_scope']
            source_type=rule['source_type_scope']
            account=rule['account_scope']
            institution=rule['institution_scope']
        prepared={}
        operations=0
        expected_revision=revision + (1 if action=='update_scope' else 0)
        for item in candidates:
            candidate=merchant_matching.core(item['description'],item.get('location',''))
            if not merchant_matching.branch_match(anchor,candidate):
                continue
            if source=='samples':
                if ((_country(item.get('country')) or '')!=country
                        or (item.get('amount_direction') or 'unknown')!=direction
                        or item.get('source_type','')!=source_type):
                    continue
                candidate_account=candidate_institution=''
            else:
                mapping=json.loads(item.get('mapping') or '{}')
                candidate_direction=('outflow' if item.get('amount_cents',0)<0 else
                                     'inflow' if item.get('amount_cents',0)>0 else 'zero')
                if ((_country(item.get('country')) or '')!=country
                        or candidate_direction!=direction
                        or item.get('source_type','')!=source_type
                        or item.get('account','')!=account
                        or mapping.get('institution','')!=institution):
                    continue
                candidate_account=account
                candidate_institution=institution
            if operations>=1000:
                break
            from money.merchant_index import corroborate_branch
            proof=corroborate_branch(self.merchant_index_path,anchor,candidate,
                                     item.get('location',''),country)
            proof['rule_revision']=expected_revision
            key=merchant_matching.branch_proof_key(
                anchor,candidate,account=candidate_account,
                institution=candidate_institution,country=country,
                direction=direction,source_type=source_type,
                location=item.get('location',''))
            prepared[key]=proof
            prepared[str(rule_id)]=proof
            operations+=1
        return prepared

    def _learn_category(self, db, source, proposal, tx, institution, category,
                        match_scope='exact'):
        evidence = json.loads(proposal['evidence'])
        core = merchant_matching.core(tx['description'], evidence.get('location', ''))
        if not core:
            return
        mapping = json.loads(db.execute('SELECT mapping FROM imports WHERE id=?',
                                        (tx['import_id'],)).fetchone()[0])
        country = _country(evidence.get('country')) or ''
        direction = 'outflow' if tx['amount_cents'] < 0 else 'inflow' if tx['amount_cents'] > 0 else 'zero'
        source_type=evidence.get('source_type','')
        existing = db.execute('''SELECT id,match_scope,category FROM confirmed_category_rules
          WHERE source=? AND source_hash='' AND core=? AND account_scope=? AND institution_scope=?
          AND country_scope=? AND direction_scope=? AND source_type_scope=?
          AND matching_version=? AND deleted=0''',
          (source,core,tx['account'],mapping.get('institution',''),country,direction,source_type,
           merchant_matching.MATCHING_VERSION)).fetchall()
        if existing:
            if len(existing) != 1 or existing[0]['category'] != category:
                return
            # Scope changes are only made through the preview/CAS correction flow.
            if existing[0]['match_scope'] != match_scope:
                return
            rule_id = existing[0]['id']
        else:
            rule_id = db.execute('''INSERT INTO confirmed_category_rules
          (source,source_hash,core,account_scope,institution_scope,country_scope,direction_scope,source_type_scope,category,matching_version,match_scope)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)''',
          (source,'',core,tx['account'],mapping.get('institution',''),country,direction,source_type,
           category,merchant_matching.MATCHING_VERSION,match_scope)).lastrowid
        if not db.execute('''SELECT 1 FROM confirmed_merchant_aliases
          WHERE rule_id=? AND description=?''',(rule_id,tx['description'])).fetchone():
            db.execute('INSERT INTO confirmed_merchant_aliases(source,rule_id,description,core) VALUES(?,?,?,?)',
                       (source,rule_id,tx['description'],core))

    def _learn_sample_category(self, db, proposal, baseline, category, match_scope='exact'):
        evidence=json.loads(proposal['evidence'])
        source_hash=baseline[0]['source_hash']
        core=merchant_matching.core(evidence['description'],evidence.get('location',''))
        if not core: return
        country=_country(evidence.get('country')) or ''
        direction=evidence.get('amount_direction') or 'unknown'
        source_type=evidence.get('source_type','')
        existing=db.execute('''SELECT id,match_scope,category FROM confirmed_category_rules
          WHERE source='samples' AND source_hash=? AND core=? AND account_scope=''
          AND institution_scope='' AND country_scope=? AND direction_scope=?
          AND source_type_scope=? AND matching_version=? AND deleted=0''',
          (source_hash,core,country,direction,source_type,
           merchant_matching.MATCHING_VERSION)).fetchall()
        if existing:
            if len(existing) != 1 or existing[0]['category'] != category:
                return
            if existing[0]['match_scope'] != match_scope:
                return
            rule_id=existing[0]['id']
        else:
            rule_id=db.execute('''INSERT INTO confirmed_category_rules
              (source,source_hash,core,country_scope,direction_scope,source_type_scope,
               category,matching_version,match_scope)
              VALUES('samples',?,?,?,?,?,?,?,?)''',
              (source_hash,core,country,direction,source_type,category,
               merchant_matching.MATCHING_VERSION,match_scope)).lastrowid
        if not db.execute('SELECT 1 FROM confirmed_merchant_aliases WHERE rule_id=? AND description=?',
                          (rule_id,evidence['description'])).fetchone():
            db.execute('INSERT INTO confirmed_merchant_aliases(source,rule_id,description,core) VALUES(?,?,?,?)',
                       ('samples',rule_id,evidence['description'],core))

    def _apply_confirmed_type_rules(self, db, *, places_proofs=None,
                                    exclude_transaction_ids=()):
        """Reuse saved ledger types on unprotected history before categorization."""
        if not db.execute('''SELECT 1 FROM confirmed_transaction_type_rules
            WHERE active=1 LIMIT 1''').fetchone():
            return 0
        rows = db.execute('''SELECT t.*,i.mapping,i.source,a.account_type,
                coalesce(d.manual_override,0) manual_override
            FROM transactions t JOIN imports i ON i.id=t.import_id
            JOIN accounts a ON a.id=t.account_id
            LEFT JOIN classification_decisions d ON d.transaction_id=t.id
            WHERE t.type_rule_id IS NULL AND t.kind IN ('expense','income')
              AND t.amount_cents != 0 AND coalesce(d.manual_override,0)=0
              AND NOT EXISTS (SELECT 1 FROM transfer_pairs p
                WHERE p.debit_transaction_id=t.id OR p.credit_transaction_id=t.id)
            ORDER BY t.id''').fetchall()
        source_rows = {}
        plan = []
        for raw_row in rows:
            row = dict(raw_row)
            if row['id'] in exclude_transaction_ids:
                continue
            if row['account_type'] != 'regular':
                continue
            mapping = json.loads(row['mapping'])
            if row['import_id'] not in source_rows:
                columns = self._source_columns(mapping)
                required = {columns['date'], columns['description'], columns['amount']}
                headers, records = read_statement(row['source'].removeprefix('\ufeff'), required)
                source_rows[row['import_id']] = {
                    source_row: dict(zip(headers, values)) for source_row, values in records
                }
            raw = source_rows[row['import_id']].get(row['source_row'], {})
            evidence = merchant_matching.ledger_context(raw)
            country = _country(evidence.get('country') or mapping.get('country')) or ''
            rule = transfers.confirmed_type(
                db, row['description'], row['account'], mapping.get('institution', ''),
                evidence.get('source_type', ''), amount_cents=row['amount_cents'],
                country=country, account_type=row['account_type'],
                details=row.get('details', ''))
            if not rule:
                continue
            category_rule = None
            if rule['kind'] == 'transfer':
                category_rule = self._confirmed_rule(
                    evidence, row, db=db, places_proofs=places_proofs)
            current_category = row['category']
            if rule['kind'] in ('transfer', 'paypal_transfer'):
                category = (current_category if current_category != 'Uncategorized'
                            else category_rule['category'] if category_rule else 'Other')
            else:
                category = current_category
            plan.append((row, rule, category_rule, category))

        transfer_ids = []
        final_types = {}
        changed_ids = set()
        for row, rule, category_rule, category in plan:
            if rule['kind'] == 'transfer':
                cursor = db.execute('''UPDATE transactions SET type_rule_id=?,
                    type_rule_revision=?,type_rule_baseline_kind=?
                    WHERE id=? AND review_version=? AND type_rule_id IS NULL
                      AND coalesce((SELECT manual_override FROM classification_decisions
                                    WHERE transaction_id=?),0)=0''',
                    (rule['id'], rule['revision'], row['kind'], row['id'],
                     row['review_version'], row['id']))
                if cursor.rowcount != 1:
                    continue
                transfers.classify(db, row['id'], transfer=True, category=category,
                                   defer_pairing=True)
                transfer_ids.append(row['id'])
                final_types[row['id']] = 'transfer'
            elif rule['kind'] == 'paypal_transfer':
                cursor = db.execute('''UPDATE transactions SET kind='expense',category=?,
                    paypal_transfer_intent=1,type_rule_id=?,type_rule_revision=?,
                    type_rule_baseline_kind=?,review_version=review_version+1
                    WHERE id=? AND review_version=? AND type_rule_id IS NULL
                      AND coalesce((SELECT manual_override FROM classification_decisions
                                    WHERE transaction_id=?),0)=0''',
                    (category, rule['id'], rule['revision'], row['kind'], row['id'],
                     row['review_version'], row['id']))
                if cursor.rowcount != 1:
                    continue
                final_types[row['id']] = 'paypal_transfer'
            else:
                cursor = db.execute('''UPDATE transactions SET kind=?,category=?,
                    type_rule_id=?,type_rule_revision=?,type_rule_baseline_kind=?,
                    review_version=review_version+1
                    WHERE id=? AND review_version=? AND type_rule_id IS NULL
                      AND coalesce((SELECT manual_override FROM classification_decisions
                                    WHERE transaction_id=?),0)=0''',
                    (rule['kind'], category, rule['id'], rule['revision'], row['kind'],
                     row['id'], row['review_version'], row['id']))
                if cursor.rowcount != 1:
                    continue
                final_types[row['id']] = rule['kind']
            changed_ids.add(row['id'])
            if category_rule and row['category'] == 'Uncategorized':
                from money.normalization import NORMALIZATION_VERSION
                provenance = _json({
                    'source': 'confirmed_category_rule', 'rule_id': category_rule['id'],
                    'revision': category_rule['revision'],
                    'matching_version': category_rule['matching_version'],
                    'match_scope': category_rule['match_scope'],
                    'match_method': category_rule.get('_match_method', 'exact_core'),
                    'places_evidence': category_rule.get(
                        '_places_evidence', {'status': 'not_consulted', 'method': 'exact_core'}),
                })
                db.execute('''INSERT INTO classification_decisions(transaction_id,status,category,
                    normalization_version,rules_version,category_set_version,category_provenance,
                    manual_override)
                    VALUES(?,'accepted',?,?,'confirmed-category-v1',?,?,0)
                    ON CONFLICT(transaction_id) DO UPDATE SET status='accepted',
                    category=excluded.category,category_provenance=excluded.category_provenance,
                    manual_override=0,category_confidence=NULL,updated_at=CURRENT_TIMESTAMP''',
                    (row['id'], category, NORMALIZATION_VERSION,
                     categorization.CATEGORY_SET_VERSION, provenance))

        if transfer_ids:
            transfers.reconcile(
                db, transfer_ids, exclude_transaction_ids=exclude_transaction_ids)
        paypal_ids = [row['id'] for row, rule, _, _ in plan
                      if rule['kind'] == 'paypal_transfer' and row['id'] in changed_ids]
        if paypal_ids:
            from money.ledger import Ledger
            Ledger.reconcile_paypal_funding(db)
        if not changed_ids:
            return 0

        proposals = db.execute('''SELECT id,group_key,decision,baseline
            FROM categorization_proposals WHERE source='ledger' AND status='proposed'
            ORDER BY id''').fetchall()
        for proposal in proposals:
            baseline = json.loads(proposal['baseline'])
            member_ids = {item.get('id') for item in baseline}
            if not member_ids & changed_ids:
                continue
            current = []
            for item in baseline:
                row = db.execute('''SELECT id,kind,category,review_version
                    FROM transactions WHERE id=?''', (item['id'],)).fetchone()
                if not row:
                    current = []
                    break
                state, _ = transfers.status(db, item['id'])
                paypal_transfer = db.execute(
                    'SELECT paypal_transfer_intent FROM transactions WHERE id=?',
                    (item['id'],)).fetchone()[0]
                transaction_type = ('paypal_transfer' if paypal_transfer else
                                    'transfer' if state in ('unpaired', 'paired', 'legacy')
                                    else row['kind'])
                current.append({
                    'id': row['id'], 'kind': row['kind'], 'category': row['category'],
                    'review_version': row['review_version'], 'transaction_type': transaction_type,
                })
            fully_applied = bool(current) and member_ids.issubset(changed_ids)
            types = {item['transaction_type'] for item in current}
            if len(types) != 1:
                fully_applied = False
            kind = next(iter(types)) if len(types) == 1 else None
            decision = {
                'proposed_kind': kind,
                'proposed_category': (current[0]['category']
                                      if current and kind in ('expense', 'transfer',
                                                              'paypal_transfer') else None),
                'reason': 'confirmed_transaction_type_rule',
            }
            expense_needs_category = (
                kind == 'expense' and any(item['category'] == 'Uncategorized'
                                          for item in current))
            if expense_needs_category and fully_applied:
                old_decision = json.loads(proposal['decision'])
                decision['proposed_category'] = old_decision.get('proposed_category')
                decision['reason'] = old_decision.get('reason', 'confirmed_transaction_type_rule')
            next_status = ('proposed' if expense_needs_category and fully_applied
                           else 'approved' if fully_applied else 'stale')
            db.execute('''UPDATE categorization_proposals SET status=?,decision=?,baseline=?,
                revision=revision+1 WHERE id=? AND status='proposed' ''',
                (next_status, _json(decision),
                 _json([{key: item[key] for key in ('id', 'review_version', 'kind', 'category')}
                         for item in current]), proposal['id']))
        return len(changed_ids)

    def _confirmed_rule(self, evidence, tx, db=None, source='ledger', source_hash='',
                        places_proofs=None):
        mapping = json.loads(tx.get('mapping') or '{}')
        direction = 'outflow' if tx.get('amount_cents', 0) < 0 else 'inflow' if tx.get('amount_cents', 0) > 0 else 'zero'
        if places_proofs is not None and self.merchant_index_path:
            from money.merchant_index import branch_proof_is_current
            places_proofs={key:proof for key,proof in places_proofs.items()
                           if branch_proof_is_current(self.merchant_index_path,proof)}
        if places_proofs is None and source == 'ledger' and self.merchant_index_path:
            if db is not None and db.in_transaction:
                places_proofs={}
            else:
                connection=db
                if connection is None:
                    with self._db() as connection:
                        places_proofs=merchant_matching.branch_place_proofs(
                            connection,description=tx['description'],
                            location=evidence.get('location',''),account=tx.get('account',''),
                            institution=mapping.get('institution',''),
                            country=_country(evidence.get('country')) or '',direction=direction,
                            source_type=evidence.get('source_type',''),
                            index_path=self.merchant_index_path)
                else:
                    places_proofs=merchant_matching.branch_place_proofs(
                        connection,description=tx['description'],
                        location=evidence.get('location',''),account=tx.get('account',''),
                        institution=mapping.get('institution',''),
                        country=_country(evidence.get('country')) or '',direction=direction,
                        source_type=evidence.get('source_type',''),
                        index_path=self.merchant_index_path)
        def lookup(connection):
            if source == 'ledger':
                legacy=merchant_rules.resolve(connection,tx['description'],
                    account=tx.get('account',''),institution=mapping.get('institution',''))
                if legacy and legacy.get('status')=='review':
                    return []
            if source == 'ledger':
                row=merchant_matching.confirmed_category_for(connection,
                    description=tx['description'],location=evidence.get('location',''),
                    account=tx.get('account',''),institution=mapping.get('institution',''),
                    country=_country(evidence.get('country')) or '',direction=direction,
                    source_type=evidence.get('source_type',''),
                    places_proofs=places_proofs,
                    places_required=bool(self.merchant_index_path))
                rows=[row] if row else []
            else:
                rows=connection.execute('''SELECT * FROM confirmed_category_rules WHERE source=? AND active=1
                  AND source_hash=? AND core=? AND account_scope='' AND institution_scope=''
                  AND country_scope=? AND direction_scope=? AND source_type_scope=?
                  AND matching_version=?''',
                  (source,source_hash,merchant_matching.core(tx['description'],evidence.get('location','')),
                   _country(evidence.get('country')) or '',direction,evidence.get('source_type',''),
                   merchant_matching.MATCHING_VERSION)).fetchall()
            if source=='ledger' and legacy and legacy.get('category') and any(
                    row['category'] != legacy['category'] for row in rows):
                return []
            return rows
        if db is None:
            with self._db() as connection:
                rows = lookup(connection)
        else:
            rows = lookup(db)
        categories = {row['category'] for row in rows}
        return rows[0] if len(categories) == 1 and rows else None

    def _confirmed_sample_rule(self,evidence,item,db,places_proofs=None):
        if places_proofs is not None and self.merchant_index_path:
            from money.merchant_index import branch_proof_is_current
            places_proofs={key:proof for key,proof in places_proofs.items()
                           if branch_proof_is_current(self.merchant_index_path,proof)}
        source_hash=item['source_hash']
        core=merchant_matching.core(item['description'],item.get('location',''))
        direction=item.get('amount_direction') or 'unknown'
        country=_country(item.get('country')) or ''
        source_type=item.get('source_type','')
        rows=db.execute('''SELECT * FROM confirmed_category_rules WHERE source='samples' AND source_hash=?
          AND active=1 AND account_scope='' AND institution_scope=''
          AND country_scope=? AND direction_scope=? AND source_type_scope=? AND matching_version=?''',
          (source_hash,country,direction,source_type,merchant_matching.MATCHING_VERSION)).fetchmany(101)
        rows=[row for row in rows if row['core'] == core or (
            row['match_scope'] == 'branches' and merchant_matching.branch_match(row['core'], core))]
        if len(rows) != 1 or merchant_matching.alias_is_excluded(
                db,rows[0]['id'],item['description']):
            return None
        rule=rows[0]
        if rule['core'] != core and rule['match_scope'] == 'branches':
            key=merchant_matching.branch_proof_key(
                rule['core'],core,country=country,direction=direction,
                source_type=source_type,location=item.get('location',''))
            places=((places_proofs or {}).get(str(rule['id']))
                    or (places_proofs or {}).get(key)
                    or (places_proofs or {}).get(rule['core']))
            if places is None and self.merchant_index_path:
                if db.in_transaction:
                    return None
                from money.merchant_index import corroborate_branch
                places=corroborate_branch(self.merchant_index_path,rule['core'],core,
                                          item.get('location',''),_country(item.get('country')))
            if (places and places.get('rule_revision') is not None
                    and places['rule_revision'] != rule['revision']):
                return None
            places=places or {'status':'unavailable','method':'index_not_configured'}
            if places['status'] in ('conflict','ambiguous'):
                return None
            rule=dict(rule)
            rule['_match_method']='whole_token_branch'
            rule['_places_evidence']=places
        else:
            rule=dict(rule)
            rule['_match_method']='exact_core'
            rule['_places_evidence']={'status':'not_consulted','method':'exact_core'}
        return rule

    def _apply_sample_members(self,members,rule,db=None):
        def apply(connection):
            current_hash=hashlib.sha256(Path(self.sample_labels_path).read_bytes()).hexdigest()
            if any(member['source_hash']!=current_hash for member in members):
                raise Conflict('Prepared sample source changed; reload the sample review.')
            saved=connection.execute('''SELECT id FROM confirmed_category_rules WHERE id=? AND source='samples'
              AND active=1 AND revision=? AND source_hash=? AND category=? AND matching_version=?''',
                  (rule['id'],rule['revision'],current_hash,rule['category'],merchant_matching.MATCHING_VERSION)).fetchone()
            if not saved:return False
            if any(connection.execute('SELECT 1 FROM sample_category_decisions WHERE evidence_id=? AND source_hash=?',
                                      (member['evidence_id'],current_hash)).fetchone() for member in members):
                return False
            for member in members:
                connection.execute('''INSERT INTO sample_category_decisions
                  (evidence_id,source_hash,category,judgment) VALUES(?,?,?,?)''',
                  (member['evidence_id'],current_hash,rule['category'],
                   _json({'source':'confirmed_category_rule','rule_id':rule['id'],
                          'revision':rule['revision'],'matching_version':rule['matching_version'],
                          'match_scope':rule['match_scope'],
                          'match_method':rule.get('_match_method','exact_core'),
                          'places_evidence':rule.get('_places_evidence',
                              {'status':'not_consulted','method':'exact_core'})})))
            return True
        if db is not None:return apply(db)
        with self._db() as connection:
            connection.execute('BEGIN IMMEDIATE')
            return apply(connection)

    def _mark_auto_proposal(self,source,key,evidence,decision,baseline):
        with self._db() as db:
            db.execute('''UPDATE categorization_proposals SET status='approved',
              decision=?,baseline=? WHERE source=? AND group_key=? AND status='proposed' ''',
              (_json(decision),_json(baseline),source,key))

    def _apply_confirmed_members(self, members, rule, db=None):
        changed = False
        def apply(connection):
            nonlocal changed
            saved=connection.execute('''SELECT * FROM confirmed_category_rules
              WHERE id=? AND source='ledger' AND active=1 AND revision=?
              AND category=? AND matching_version=?''',
              (rule['id'],rule['revision'],rule['category'],merchant_matching.MATCHING_VERSION)).fetchone()
            if not saved:
                return
            current=[]
            for member in members:
                row = connection.execute('''SELECT t.*,coalesce(d.manual_override,0) manual_override
                  FROM transactions t LEFT JOIN classification_decisions d ON d.transaction_id=t.id
                  WHERE t.id=?''',(member['id'],)).fetchone()
                if (not row or row['manual_override'] or row['kind'] != 'expense'
                        or row['category'] != 'Uncategorized'
                        or row['review_version'] != member.get('review_version')
                        or connection.execute('''SELECT 1 FROM transfer_pairs
                            WHERE debit_transaction_id=? OR credit_transaction_id=?''',
                            (member['id'], member['id'])).fetchone()):
                    return
                current.append(row)
            if not current:
                return
            # Existing explicit always-review/conflict rules veto learned reuse.
            for row in current:
                legacy=merchant_rules.resolve(connection,row['description'],account=row['account'],
                    institution=json.loads(connection.execute('SELECT mapping FROM imports WHERE id=?',
                       (row['import_id'],)).fetchone()[0]).get('institution',''))
                if legacy and (legacy.get('status')=='review' or
                    (legacy.get('category') and legacy['category'] != rule['category'])):
                    return
            for member in members:
                if connection.execute('''UPDATE transactions SET category=?,review_version=review_version+1
                    WHERE id=? AND review_version=? AND kind='expense' AND category='Uncategorized'
                    AND NOT EXISTS(SELECT 1 FROM classification_decisions WHERE transaction_id=? AND manual_override=1)''',
                    (rule['category'],member['id'],member['review_version'],member['id'])).rowcount != 1:
                    continue
                from money.normalization import NORMALIZATION_VERSION
                connection.execute('''INSERT INTO classification_decisions(transaction_id,status,category,
                  normalization_version,rules_version,category_set_version,category_provenance,manual_override)
                  VALUES(?,'accepted',?,?,'confirmed-category-v1',? ,?,0)
                  ON CONFLICT(transaction_id) DO UPDATE SET status='accepted',category=excluded.category,
                  category_provenance=excluded.category_provenance,manual_override=0''',
                  (member['id'],rule['category'],NORMALIZATION_VERSION,categorization.CATEGORY_SET_VERSION,
                   _json({'source':'confirmed_category_rule','rule_id':rule['id'],
                          'revision':rule['revision'],'matching_version':rule['matching_version'],
                          'match_scope':rule['match_scope'],
                          'match_method':rule.get('_match_method', 'exact_core'),
                          'places_evidence':rule.get('_places_evidence',
                              {'status':'not_available','method':'none'})})))
                changed = True
        if db is None:
            with self._db() as connection:
                connection.execute('BEGIN IMMEDIATE')
                apply(connection)
        else:
            apply(db)
        return changed

    def _rescan_confirmed(self, db, source, exclude_groups, places_proofs=None):
        applied = []
        pending = db.execute("SELECT * FROM categorization_proposals WHERE source=? AND status='proposed'",
                             (source,)).fetchall()
        excluded = set(exclude_groups)
        for proposal in pending:
            if proposal['group_key'] in excluded:
                continue
            evidence, baseline = json.loads(proposal['evidence']), json.loads(proposal['baseline'])
            if not baseline:
                continue
            if source == 'ledger':
                member = db.execute('''SELECT t.*,i.mapping,coalesce(d.manual_override,0) manual_override
                  FROM transactions t JOIN imports i ON i.id=t.import_id LEFT JOIN classification_decisions d
                  ON d.transaction_id=t.id WHERE t.id=?''',(baseline[0]['id'],)).fetchone()
                if not member or member['kind'] != 'expense' or member['manual_override']:
                    continue
                decision=json.loads(proposal['decision'])
                if decision.get('proposed_kind') != 'expense':
                    continue
                rule = self._confirmed_rule(evidence,dict(member),db=db,
                                            places_proofs=places_proofs)
                if not rule: continue
                eligible = True
                for item in baseline:
                    row = db.execute('SELECT kind,category,review_version FROM transactions WHERE id=?',(item['id'],)).fetchone()
                    if (not row or row['kind'] != 'expense' or row['category'] != 'Uncategorized'
                            or row['review_version'] != item['review_version']
                            or db.execute('''SELECT 1 FROM transfer_pairs
                                WHERE debit_transaction_id=? OR credit_transaction_id=?''',
                                (item['id'], item['id'])).fetchone()):
                        eligible = False; break
                applied_group=eligible and self._apply_confirmed_members(baseline,rule,db=db)
            else:
                if any(db.execute('SELECT 1 FROM sample_category_decisions WHERE evidence_id=? AND source_hash=?',
                                  (item['evidence_id'],item['source_hash'])).fetchone() for item in baseline):
                    continue
                rule=self._confirmed_sample_rule(
                    evidence,dict(evidence,**{'source_hash':baseline[0]['source_hash']}),db,
                    places_proofs=places_proofs)
                applied_group=bool(rule and self._apply_sample_members(baseline,rule,db=db))
            if applied_group:
                db.execute("UPDATE categorization_proposals SET status='approved' WHERE id=?",(proposal['id'],))
                applied.append(proposal['group_key'])
        return len(applied), applied

    def rules(self, source='ledger', include_deleted=False):
        if source not in ('ledger','samples'): raise ValueError('Invalid source.')
        if type(include_deleted) is not bool:
            raise ValueError('Include deleted must be a boolean.')
        with self._db() as db:
            rows=db.execute('''SELECT * FROM confirmed_category_rules
                WHERE source=? AND (deleted=0 OR ?) ORDER BY id''',
                (source,include_deleted)).fetchall()
            return {'rules':[dict(row,aliases=[dict(a) for a in db.execute(
                'SELECT id,description,core,active FROM confirmed_merchant_aliases WHERE rule_id=?',
                (row['id'],)).fetchall()]) for row in rows]}

    def transaction_type_rules(self, include_deleted=False):
        if type(include_deleted) is not bool:
            raise ValueError('Include deleted must be a boolean.')
        with self._db() as db:
            rows = db.execute('''SELECT id,description,account_scope,institution_scope,country_scope,
                kind,active,revision,match_scope,source_type_scope,direction_scope,deleted
                FROM confirmed_transaction_type_rules WHERE deleted=0 OR ?
                ORDER BY id''', (include_deleted,)).fetchall()
        return {'rules': [dict(row) for row in rows]}

    def rule_transactions(self, rule_kind, rule_id, revision, source='ledger', view='applied',
                          offset=0, limit=20, snapshot_id=None):
        from money.rule_inspection import inspect_rule
        with self._db() as db:
            db.execute('BEGIN')
            return inspect_rule(self, db, rule_kind, rule_id, revision, source, view,
                                offset, limit, snapshot_id)

    def preview_transaction_type_rule(self, rule_id, revision, action, kind=None):
        request = self._validate_type_rule_request(rule_id, revision, action, kind)
        with self._db() as db:
            db.execute('BEGIN')
            rule = db.execute('SELECT * FROM confirmed_transaction_type_rules WHERE id=?',
                              (rule_id,)).fetchone()
            if rule is None or rule['revision'] != revision or rule['deleted']:
                raise Conflict('Transaction type rule changed; reload Rules.')
            snapshots = self._matching_type_rule_rows(
                db, rule, target_kind=kind if action == 'update_type' else None)
            rule_baselines = [tuple(row) for row in db.execute('''SELECT id,revision,kind,active,
                description,account_scope,institution_scope,country_scope,match_scope,
                source_type_scope,direction_scope
                FROM confirmed_transaction_type_rules ORDER BY id''')]
            from money.rule_inspection import type_rule_impacts
            impacts = type_rule_impacts(snapshots, rule_id)
        token = uuid.uuid4().hex
        self._type_rule_previews[token] = {
            **request,
            'snapshots': snapshots,
            'rule_baselines': rule_baselines,
            'active': bool(rule['active']),
        }
        return {'rule_id': rule_id, 'revision': revision, 'action': action,
                **({'kind': kind} if kind is not None else {}),
                'preview_token': token,
                'impacts': impacts}

    def update_transaction_type_rule(self, rule_id, revision, action, preview_token, kind=None,
                                     operation_id=None):
        request = self._validate_type_rule_request(rule_id, revision, action, kind)
        preview = self._type_rule_previews.get(preview_token)
        if not preview or any(preview.get(key) != value for key, value in request.items()):
            raise Conflict('Transaction type preview is unavailable; preview the correction again.')
        with self._db() as db:
            db.execute('BEGIN IMMEDIATE')
            operation = None
            if action == 'delete':
                from money.rule_lifecycle import prepare_operation
                operation = prepare_operation(db, 'type_rule_delete', {
                    'rule_id': rule_id, 'revision': revision, 'action': action,
                    'preview_token': preview_token, 'operation_id': operation_id})
            elif operation_id is not None:
                raise ValueError('Operation ID is only accepted for rule deletion.')
            rule = db.execute('SELECT * FROM confirmed_transaction_type_rules WHERE id=?',
                              (rule_id,)).fetchone()
            if rule is None or rule['revision'] != revision or rule['deleted']:
                raise Conflict('Transaction type rule changed; reload Rules.')
            current = self._matching_type_rule_rows(
                db, rule, target_kind=kind if action == 'update_type' else None)
            if current != preview['snapshots']:
                raise Conflict('Affected transactions changed; preview the correction again.')
            current_rules = [tuple(row) for row in db.execute('''SELECT id,revision,kind,active,
                description,account_scope,institution_scope,country_scope,match_scope,
                source_type_scope,direction_scope
                FROM confirmed_transaction_type_rules ORDER BY id''')]
            if current_rules != preview['rule_baselines']:
                raise Conflict('A transaction type rule changed; preview the correction again.')

            next_revision = revision + 1
            if action == 'update_type':
                db.execute('''UPDATE confirmed_transaction_type_rules SET kind=?,revision=?
                    WHERE id=? AND revision=?''', (kind, next_revision, rule_id, revision))
            else:
                db.execute('''UPDATE confirmed_transaction_type_rules SET active=0,revision=?,deleted=?
                    WHERE id=? AND revision=?''', (next_revision, int(action == 'delete'), rule_id, revision))

            affected_ids = []
            classifications = []
            for item in current:
                if item['manual_override'] or item['legacy']:
                    continue
                if action in ('disable', 'delete'):
                    if item['type_rule_id'] != rule_id:
                        continue
                    target_kind = item['type_rule_baseline_kind']
                    rule_id_value, rule_revision, baseline_kind = None, 0, ''
                else:
                    if item['type_rule_id'] not in (None, rule_id):
                        continue
                    target_kind = kind
                    baseline_kind = (item['type_rule_baseline_kind']
                                     if item['type_rule_id'] == rule_id
                                     else item['kind'])
                    rule_id_value, rule_revision = rule_id, next_revision
                stored_kind = ('expense' if target_kind in ('transfer', 'paypal_transfer')
                               else target_kind)
                category = item['category']
                if target_kind in ('transfer', 'paypal_transfer') and category in (
                        '', 'Uncategorized'):
                    category = 'Other'
                cursor = db.execute('''UPDATE transactions SET kind=?,category=?,
                    paypal_transfer_intent=?,
                    type_rule_id=?,type_rule_revision=?,type_rule_baseline_kind=?,
                    review_version=review_version+1 WHERE id=? AND review_version=?''',
                    (stored_kind, category, int(target_kind == 'paypal_transfer'),
                     rule_id_value, rule_revision, baseline_kind, item['id'],
                     item['review_version']))
                if cursor.rowcount != 1:
                    raise Conflict('Affected transaction changed; reload Rules.')
                classifications.append((item['id'], target_kind, category))
                affected_ids.append(item['id'])

            for transaction_id, target_kind, category in classifications:
                transfers.classify(db, transaction_id, transfer=target_kind == 'transfer',
                                   category=category, defer_pairing=target_kind == 'transfer')
            transfers.reconcile(db, [transaction_id for transaction_id, target_kind, _
                                     in classifications if target_kind == 'transfer'])
            if any(item['paypal_transfer_intent'] or kind == 'paypal_transfer'
                   for item in current):
                from money.ledger import Ledger
                Ledger.reconcile_paypal_funding(db)
            if affected_ids:
                db.executemany('''UPDATE categorization_proposals SET status='stale'
                    WHERE source='ledger' AND status='proposed' AND EXISTS (
                      SELECT 1 FROM json_each(categorization_proposals.baseline) member
                      WHERE json_extract(member.value,'$.id')=?)''',
                    [(identifier,) for identifier in affected_ids])
            result = {'rule_id': rule_id, 'revision': next_revision, 'action': action,
                      **({'kind': kind} if kind is not None else {}),
                      'active': 1 if action == 'update_type' else 0}
            if operation:
                from money.rule_lifecycle import save_operation
                result = save_operation(db, operation, dict(result, deleted=True))
        self._type_rule_previews.pop(preview_token, None)
        return result

    @staticmethod
    def _validate_type_rule_request(rule_id, revision, action, kind):
        if (type(rule_id) is not int or rule_id < 1
                or type(revision) is not int or revision < 1
                or action not in ('update_type', 'disable', 'delete')
                or (action == 'update_type' and kind not in
                    ('expense', 'income', 'transfer', 'paypal_transfer',
                     'investment', 'contribution'))
                or (action in ('disable', 'delete') and kind is not None)):
            raise ValueError('Invalid transaction type rule correction.')
        return {'rule_id': rule_id, 'revision': revision, 'action': action, 'kind': kind}

    @staticmethod
    def _matching_type_rule_rows(db, rule, target_kind=None):
        from money.merchant_rules import primary_description
        matched = []
        rows = db.execute('''SELECT t.*,i.mapping,a.account_type,
            coalesce(d.manual_override,0) manual_override
            FROM transactions t JOIN imports i ON i.id=t.import_id
            JOIN accounts a ON a.id=t.account_id
            LEFT JOIN classification_decisions d ON d.transaction_id=t.id
            ORDER BY t.id''').fetchall()
        source_rows = {}
        for row in rows:
            if row['account_type'] != 'regular':
                continue
            mapping = json.loads(row['mapping'])
            if row['import_id'] not in source_rows:
                columns = CategorizationJobs._source_columns(mapping)
                required = {columns['date'], columns['description'], columns['amount']}
                source = db.execute('SELECT source FROM imports WHERE id=?',
                                    (row['import_id'],)).fetchone()[0]
                headers, records = read_statement(source.removeprefix('\ufeff'), required)
                source_rows[row['import_id']] = {
                    source_row: dict(zip(headers, values)) for source_row, values in records}
            raw = source_rows[row['import_id']].get(row['source_row'], {})
            evidence = merchant_matching.ledger_context(raw)
            if rule['source_type_scope'] and evidence.get('source_type', '') != rule['source_type_scope']:
                continue
            if rule['country_scope'] and (_country(evidence.get('country')) or '') != rule['country_scope']:
                continue
            direction = ('outflow' if row['amount_cents'] < 0 else
                         'inflow' if row['amount_cents'] > 0 else 'zero')
            if rule['direction_scope'] and direction != rule['direction_scope']:
                continue
            if ((rule['account_scope'] and row['account'] != rule['account_scope'])
                    or (rule['institution_scope'] and mapping.get('institution', '') != rule['institution_scope'])):
                continue
            if rule['match_scope'] == 'exact':
                matches = primary_description(row['description']) == rule['description']
            else:
                candidate = merchant_matching.core(row['description'], evidence.get('location', ''))
                matches = (candidate == rule['description'] or
                           merchant_matching.branch_match(rule['description'], candidate))
            if not matches:
                continue
            matched.append({
                'id': row['id'], 'review_version': row['review_version'],
                'kind': row['kind'], 'category': row['category'],
                'account_type': row['account_type'],
                'transfer_intent': row['transfer_intent'],
                'paypal_transfer_intent': row['paypal_transfer_intent'],
                'legacy': row['kind'] == 'transfer' and not row['transfer_intent'],
                'type_rule_id': row['type_rule_id'],
                'type_rule_revision': row['type_rule_revision'],
                'type_rule_baseline_kind': row['type_rule_baseline_kind'],
                'manual_override': bool(row['manual_override']),
            })
        return matched

    def preview_rule(self, source, rule_id, revision, action, category=None, alias_id=None,
                     match_scope=None):
        return self._rule_change(source,rule_id,revision,action,category,alias_id,match_scope,
                                 commit=False)

    def change_rule(self, source, rule_id, revision, action, preview_token, category=None,
                    alias_id=None, match_scope=None, operation_id=None):
        return self._rule_change(source,rule_id,revision,action,category,alias_id,match_scope,
                                 commit=True,
                                 preview_token=preview_token, operation_id=operation_id)

    def _rule_change(self, source, rule_id, revision, action, category, alias_id, match_scope,
                     commit, preview_token=None, operation_id=None, _connection=None,
                     _memberships=False):
        if source not in ('ledger','samples') or type(rule_id) is not int or type(revision) is not int or action not in ('update_category','disable','delete','exclude_alias','update_scope'):
            raise ValueError('Invalid rule change.')
        if action == 'delete' and any(value is not None for value in (category, alias_id, match_scope)):
            raise ValueError('Deletion accepts no category, alias or matching-scope change.')
        if operation_id is not None and (not commit or action != 'delete'):
            raise ValueError('Operation ID is only accepted for rule deletion.')
        if action == 'update_category': category=_canonical(category)
        if action == 'update_scope' and match_scope not in ('exact','branches'):
            raise ValueError('Invalid rule scope change.')
        places_proofs=self._prepare_rule_change_places(
            source,rule_id,revision,action,match_scope)
        with self._db(_connection) as db:
            if not db.in_transaction:
                db.execute('BEGIN IMMEDIATE' if commit else 'BEGIN')
            operation = None
            if commit and action == 'delete':
                from money.rule_lifecycle import prepare_operation
                operation = prepare_operation(db, 'category_rule_delete', {
                    'source': source, 'rule_id': rule_id, 'revision': revision,
                    'action': action, 'preview_token': preview_token,
                    'operation_id': operation_id})
            rule=db.execute('SELECT * FROM confirmed_category_rules WHERE id=? AND source=?',(rule_id,source)).fetchone()
            if not rule or rule['revision'] != revision or (rule['deleted'] and not _memberships):
                raise Conflict('Rule changed; reload the rule list.')
            if source=='samples' and action in ('update_scope', 'delete'):
                current_hash=(hashlib.sha256(Path(self.sample_labels_path).read_bytes()).hexdigest()
                              if self.sample_labels_path and Path(self.sample_labels_path).is_file() else '')
                if current_hash != rule['source_hash']:
                    raise Conflict('Prepared sample source changed; reload the sample review.')
            if action == 'exclude_alias' and not db.execute('SELECT 1 FROM confirmed_merchant_aliases WHERE id=? AND rule_id=?',(alias_id,rule_id)).fetchone():
                raise ValueError('Alias not found.')
            affected=0
            pending_keys=[]
            automatic=[]
            protected_rows=[]
            excluded_alias_key = None
            if action == 'exclude_alias':
                alias = db.execute('SELECT description FROM confirmed_merchant_aliases WHERE id=? AND rule_id=?',
                                   (alias_id, rule_id)).fetchone()
                excluded_alias_key = merchant_matching.alias_key(alias['description'])
            def matches_context(transaction, mapping, evidence):
                from money.rule_inspection import category_scope_matches
                effective_scope = match_scope if action == 'update_scope' else rule['match_scope']
                return category_scope_matches(rule, transaction, mapping, evidence, effective_scope)
            if source == 'ledger':
                for proposal in db.execute("SELECT id,group_key,revision,evidence,baseline FROM categorization_proposals WHERE source='ledger' AND status='proposed'"):
                    evidence, baseline=json.loads(proposal['evidence']),json.loads(proposal['baseline'])
                    if not baseline: continue
                    matching=[]
                    for item in baseline:
                        member=db.execute('''SELECT t.*,i.mapping,coalesce(d.manual_override,0) manual_override
                          FROM transactions t JOIN imports i ON i.id=t.import_id
                          LEFT JOIN classification_decisions d ON d.transaction_id=t.id WHERE t.id=?''',
                          (item['id'],)).fetchone()
                        if (member and matches_context(member,json.loads(member['mapping']),evidence)
                                and not merchant_matching.alias_is_excluded(
                                    db, rule_id, member['description'])):
                            if (excluded_alias_key is None or merchant_matching.alias_key(
                                    member['description']) == excluded_alias_key):
                                matching.append((member,item))
                    if matching:
                        pending_keys.append((proposal['id'],proposal['group_key'],proposal['revision'],
                                             [(dict(member),item) for member,item in matching]))
                        affected += len(matching)
                automatic = db.execute('''SELECT d.transaction_id,d.updated_at,d.category_provenance,
                    t.review_version,t.kind,t.category,t.amount_cents,t.description,t.account,
                    t.import_id,t.source_row,i.mapping,i.source
                  FROM classification_decisions d JOIN transactions t ON t.id=d.transaction_id
                  JOIN imports i ON i.id=t.import_id WHERE d.manual_override=0
                  AND json_extract(d.category_provenance,'$.rule_id')=?
                  AND json_extract(d.category_provenance,'$.source')='confirmed_category_rule' ''',
                    (rule_id,)).fetchall()
                automatic_context={}
                automatic_sources={}
                for row in automatic:
                    mapping=json.loads(row['mapping'])
                    if row['import_id'] not in automatic_sources:
                        columns=self._source_columns(mapping)
                        required={columns['date'],columns['description'],columns['amount']}
                        headers,source_rows=read_statement(
                            row['source'].removeprefix('\ufeff'),required)
                        automatic_sources[row['import_id']]={
                            source_row:dict(zip(headers,values))
                            for source_row,values in source_rows}
                    raw=automatic_sources[row['import_id']].get(row['source_row'],{})
                    automatic_context[row['transaction_id']]=merchant_matching.ledger_context(raw)
                if action == 'update_scope' and match_scope == 'exact':
                    automatic=[row for row in automatic
                               if merchant_matching.core(
                                   row['description'],
                                   automatic_context.get(row['transaction_id'],{}).get(
                                       'location','')) != rule['core']]
                protected_rows=[]
                manual_rows=db.execute('''SELECT d.transaction_id,d.updated_at,d.category_provenance,
                    t.review_version,t.kind,t.category,t.amount_cents,t.description,t.account,
                    t.import_id,t.source_row,i.mapping,i.source FROM classification_decisions d
                  JOIN transactions t ON t.id=d.transaction_id JOIN imports i ON i.id=t.import_id
                  WHERE d.manual_override=1''').fetchall()
                raw_by_import={}
                for row in manual_rows:
                    mapping=json.loads(row['mapping'])
                    if row['import_id'] not in raw_by_import:
                        columns=self._source_columns(mapping)
                        required={columns['date'],columns['description'],columns['amount']}
                        headers,source_rows=read_statement(row['source'].removeprefix('\ufeff'),required)
                        raw_by_import[row['import_id']]={source_row:dict(zip(headers,values))
                                                        for source_row,values in source_rows}
                    raw=raw_by_import[row['import_id']].get(row['source_row'],{})
                    evidence=merchant_matching.ledger_context(raw)
                    if (matches_context(row,mapping,evidence)
                        and not merchant_matching.alias_is_excluded(
                            db, rule_id, row['description'])
                        and (excluded_alias_key is None or merchant_matching.alias_key(
                            row['description']) == excluded_alias_key)):
                        protected_rows.append(row)
                if alias_id is not None:
                    automatic = [row for row in automatic
                                 if merchant_matching.alias_key(row['description']) == excluded_alias_key]
            else:
                sample_rows=self._samples() or []
                sample_hash=(hashlib.sha256(Path(self.sample_labels_path).read_bytes()).hexdigest()
                             if self.sample_labels_path and Path(self.sample_labels_path).is_file() else '')
                by_id={item['evidence_id']:item for item in sample_rows}
                effective_scope = match_scope if action == 'update_scope' else rule['match_scope']
                for proposal in db.execute("SELECT id,group_key,revision,evidence,baseline FROM categorization_proposals WHERE source='samples' AND status='proposed'"):
                    evidence,baseline=json.loads(proposal['evidence']),json.loads(proposal['baseline'])
                    matched=[]
                    for item in baseline:
                        source_item=by_id.get(item.get('evidence_id'))
                        if (source_item and item.get('source_hash')==rule['source_hash']==sample_hash
                            and (merchant_matching.core(source_item['description'],source_item.get('location',''))==rule['core']
                                 or effective_scope == 'branches' and merchant_matching.branch_match(
                                     rule['core'],merchant_matching.core(source_item['description'],
                                         source_item.get('location',''))))
                            and not merchant_matching.alias_is_excluded(
                                db,rule_id,source_item['description'])
                            and (excluded_alias_key is None or merchant_matching.alias_key(
                                 source_item['description']) == excluded_alias_key)
                            and (_country(source_item.get('country')) or '')==rule['country_scope']
                            and (source_item.get('amount_direction') or 'unknown')==rule['direction_scope']
                            and source_item.get('source_type','')==rule['source_type_scope']):
                            matched.append(item)
                    if matched:
                        pending_keys.append((proposal['id'],proposal['group_key'],proposal['revision'],matched))
                automatic=db.execute('''SELECT evidence_id,source_hash,category,judgment,updated_at
                  FROM sample_category_decisions WHERE source_hash=?
                  AND json_extract(judgment,'$.rule_id')=?''',
                    (rule['source_hash'],rule_id)).fetchall()
                if action == 'update_scope' and match_scope == 'exact':
                    automatic = [row for row in automatic
                                 if (by_id.get(row['evidence_id']) and
                                     merchant_matching.core(
                                         by_id[row['evidence_id']]['description'],
                                         by_id[row['evidence_id']].get('location','')) != rule['core'])]
                elif action == 'update_scope':
                    automatic = []
                if excluded_alias_key is not None:
                    automatic = [row for row in automatic
                                 if merchant_matching.alias_key(
                                     by_id.get(row['evidence_id'], {}).get('description', ''))
                                 == excluded_alias_key]
                automatic_ids={item['evidence_id'] for item in automatic}
                protected_scope = (rule['match_scope'] if action == 'update_scope'
                                   else effective_scope)
                for item in sample_rows:
                    decision=db.execute('SELECT judgment FROM sample_category_decisions WHERE evidence_id=? AND source_hash=?',
                                        (item['evidence_id'],rule['source_hash'])).fetchone()
                    if (decision and item['evidence_id'] not in automatic_ids
                        and (merchant_matching.core(item['description'],item.get('location',''))==rule['core']
                             or protected_scope == 'branches' and merchant_matching.branch_match(
                                 rule['core'],merchant_matching.core(item['description'],
                                     item.get('location',''))))
                        and not merchant_matching.alias_is_excluded(db,rule_id,item['description'])
                        and (excluded_alias_key is None or merchant_matching.alias_key(
                            item['description']) == excluded_alias_key)
                        and (_country(item.get('country')) or '')==rule['country_scope']
                        and (item.get('amount_direction') or 'unknown')==rule['direction_scope']
                        and item.get('source_type','')==rule['source_type_scope']):
                        protected_rows.append({'evidence_id':item['evidence_id'],
                                               'judgment':decision['judgment']})
                affected=len(automatic)
            def field(row,key,default=None):
                return row[key] if key in row.keys() else default
            def pending_snapshot(members):
                if source == 'samples':
                    return [dict(item) for item in members]
                return [(dict(row),item) for row,item in members]
            token_material=[source,rule_id,revision,rule['active'],rule['match_scope'],action,
                            category,alias_id,match_scope,
                            sorted((key,value) for key,value in places_proofs.items()),
                            hashlib.sha256(Path(self.sample_labels_path).read_bytes()).hexdigest()
                            if source=='samples' and self.sample_labels_path
                            and Path(self.sample_labels_path).is_file() else '',
                             [(pid,key,rev,pending_snapshot(members))
                              for pid,key,rev,members in pending_keys],
                            [(field(row,'transaction_id',field(row,'evidence_id')),
                              field(row,'updated_at',''),field(row,'review_version'),
                              field(row,'kind'),field(row,'category'),
                              field(row,'category_provenance',field(row,'judgment')))
                             for row in automatic],
                            [(field(row,'transaction_id',field(row,'evidence_id')),
                              field(row,'updated_at',''),field(row,'review_version'),
                              field(row,'kind'),field(row,'category'),
                              field(row,'category_provenance',field(row,'judgment')))
                             for row in protected_rows],
                            [(r['id'],r['revision'],r['status']) for r in db.execute(
                              "SELECT id,revision,status FROM categorization_proposals WHERE source=? ORDER BY id",
                              (source,)).fetchall()]]
            token=hashlib.sha256(_json(token_material).encode()).hexdigest()
            if commit and preview_token != token:
                raise Conflict('Rule preview is stale; preview the change again.')
            if commit:
                if action=='update_category': db.execute('UPDATE confirmed_category_rules SET category=?,revision=revision+1 WHERE id=?',(category,rule_id))
                elif action=='update_scope':
                    db.execute('UPDATE confirmed_category_rules SET match_scope=?,revision=revision+1 WHERE id=?',(match_scope,rule_id))
                    if source == 'ledger' and match_scope == 'exact':
                        for derived_row in automatic:
                            transaction_id = derived_row['transaction_id']
                            transaction = db.execute(
                                'SELECT review_version,category FROM transactions WHERE id=?',
                                (transaction_id,)).fetchone()
                            if not transaction or transaction['category'] != rule['category']:
                                continue
                            db.execute('''UPDATE transactions SET category='Uncategorized',
                                review_version=review_version+1 WHERE id=? AND review_version=?''',
                                (transaction_id, transaction['review_version']))
                            db.execute('''UPDATE classification_decisions SET category='Uncategorized',
                                status='review',category_provenance=?,updated_at=CURRENT_TIMESTAMP
                                WHERE transaction_id=? AND manual_override=0''',
                                (_json({'source':'confirmed_category_rule','rule_id':rule_id,
                                        'revision':revision+1,'matching_version':rule['matching_version'],
                                        'reason':'scope_narrowed'}), transaction_id))
                            for approved in db.execute(
                                    "SELECT id,baseline FROM categorization_proposals WHERE source='ledger' AND status='approved'"):
                                old_baseline = json.loads(approved['baseline'])
                                if any(item.get('id') == transaction_id for item in old_baseline):
                                    fresh = []
                                    for item in old_baseline:
                                        row = db.execute('SELECT id,review_version,kind,category FROM transactions WHERE id=?',
                                                         (item['id'],)).fetchone()
                                        if row:
                                            fresh.append(dict(row))
                                    db.execute("UPDATE categorization_proposals SET status='proposed',revision=revision+1,baseline=? WHERE id=?",
                                               (_json(fresh), approved['id']))
                elif action in ('disable', 'delete'):
                    db.execute('''UPDATE confirmed_category_rules SET active=0,deleted=?,
                        revision=revision+1 WHERE id=?''', (int(action == 'delete'), rule_id))
                else:
                    db.execute('UPDATE confirmed_merchant_aliases SET active=0 WHERE id=?',(alias_id,))
                    db.execute('UPDATE confirmed_category_rules SET revision=revision+1 WHERE id=?',(rule_id,))
                if source=='ledger' and action in ('update_category','disable','delete','exclude_alias'):
                    target = category if action == 'update_category' else 'Uncategorized'
                    derived = ([{'transaction_id': row['transaction_id']} for row in automatic]
                               if action == 'exclude_alias' else
                               db.execute('''SELECT transaction_id FROM classification_decisions
                                 WHERE manual_override=0 AND json_extract(category_provenance,'$.rule_id')=?
                                 AND json_extract(category_provenance,'$.source')='confirmed_category_rule' ''',
                                 (rule_id,)).fetchall())
                    for item in derived:
                        db.execute('''UPDATE transactions SET category=?,review_version=review_version+1
                          WHERE id=? AND EXISTS(SELECT 1 FROM classification_decisions d
                          WHERE d.transaction_id=? AND d.manual_override=0)''',
                          (target,item['transaction_id'],item['transaction_id']))
                        decision_status='review' if action in ('disable','delete','exclude_alias') else 'accepted'
                        db.execute('''UPDATE classification_decisions SET category=?,status=?,
                          category_provenance=?,updated_at=CURRENT_TIMESTAMP WHERE transaction_id=? AND manual_override=0''',
                          (target,decision_status,_json({'source':'confirmed_category_rule','rule_id':rule_id,
                                         'revision':revision+1,'matching_version':rule['matching_version']}),
                           item['transaction_id']))
                if action in ('disable','delete','exclude_alias'):
                    if source=='ledger':
                        derived_ids=[row['transaction_id'] for row in derived]
                    else:
                        derived_ids=[row['evidence_id'] for row in automatic]
                        db.executemany('DELETE FROM sample_category_decisions WHERE evidence_id=? AND source_hash=?',
                                       [(row['evidence_id'],rule['source_hash']) for row in automatic])
                    for proposal in db.execute("SELECT id,baseline FROM categorization_proposals WHERE source=? AND status='approved'",(source,)):
                        baseline=json.loads(proposal['baseline'])
                        item_key='id' if source=='ledger' else 'evidence_id'
                        if any(item.get(item_key) in derived_ids for item in baseline):
                            fresh=[]
                            for item in baseline:
                                if source=='ledger':
                                    row=db.execute('SELECT id,review_version,kind,category FROM transactions WHERE id=?',(item['id'],)).fetchone()
                                    if row:fresh.append(dict(row))
                                else:
                                    fresh.append(item)
                            db.execute("UPDATE categorization_proposals SET status='proposed',revision=revision+1,baseline=? WHERE id=?",
                                       (_json(fresh),proposal['id']))
                if source == 'samples' and action == 'update_scope' and match_scope == 'exact':
                    derived_ids=[row['evidence_id'] for row in automatic]
                    db.executemany('''DELETE FROM sample_category_decisions
                      WHERE evidence_id=? AND source_hash=?''',
                      [(row['evidence_id'],rule['source_hash']) for row in automatic])
                    for proposal in db.execute(
                            "SELECT id,baseline FROM categorization_proposals WHERE source='samples' AND status='approved'"):
                        baseline=json.loads(proposal['baseline'])
                        if any(item.get('evidence_id') in derived_ids for item in baseline):
                            db.execute('''UPDATE categorization_proposals SET status='proposed',
                              revision=revision+1 WHERE id=?''',(proposal['id'],))
                if source=='samples' and action=='update_category':
                    for item in automatic:
                        judgment=json.loads(item['judgment'])
                        judgment.update(category=category,revision=revision+1)
                        db.execute('''UPDATE sample_category_decisions SET category=?,judgment=?,
                          updated_at=CURRENT_TIMESTAMP WHERE evidence_id=? AND source_hash=?
                          AND json_extract(judgment,'$.rule_id')=?''',
                          (category,_json(judgment),item['evidence_id'],rule['source_hash'],rule_id))
                if action in ('update_category','update_scope'):
                    self._rescan_confirmed(db, source, [], places_proofs=places_proofs)
            result = {'preview_token':token,'affected_pending':sum(len(members) for _,_,_,members in pending_keys),
                      'affected_automatic':len(automatic) if action in
                      ('update_category','update_scope','disable','delete','exclude_alias') else 0,
                      'protected_manual':len(protected_rows),
                      'changed':commit,'rule_id':rule_id}
            if _memberships:
                item_key = 'transaction_id' if source == 'ledger' else 'evidence_id'
                result['memberships'] = {
                    'pending': [member[0]['id'] if source == 'ledger' else member['evidence_id']
                                for _, _, _, members in pending_keys for member in members],
                    'derived': [row[item_key] for row in automatic],
                    'protected': [row[item_key] for row in protected_rows]}
            if operation:
                from money.rule_lifecycle import save_operation
                result = save_operation(db, operation, dict(result, deleted=True,
                    revision=revision + 1, source=source, action=action, active=0))
        return result

    def _merchant_metadata(self, source, evidence, baseline):
        core=merchant_matching.core(evidence.get('description',''),evidence.get('location',''))
        with self._db() as db:
            rows=db.execute('SELECT id,core FROM confirmed_category_rules WHERE source=? AND active=1',(source,)).fetchall()
            aliases=db.execute('SELECT description,core FROM confirmed_merchant_aliases WHERE source=? AND active=1',(source,)).fetchall()
        result=merchant_matching.suggest(evidence.get('description',''),[r['core'] for r in rows]+[a['core'] for a in aliases],evidence.get('location',''))
        matched=None
        if source == 'ledger' and baseline:
            with self._db() as db:
                tx=db.execute('''SELECT t.*,i.mapping FROM transactions t JOIN imports i
                  ON i.id=t.import_id WHERE t.id=?''',(baseline[0]['id'],)).fetchone()
            if tx:
                matched=self._confirmed_rule(evidence,dict(tx))
                if not matched and self.merchant_index_path:
                    from money.merchant_index import corroborate_branch
                    direction = ('outflow' if tx['amount_cents'] < 0 else
                                 'inflow' if tx['amount_cents'] > 0 else 'zero')
                    mapping = json.loads(tx['mapping'])
                    with self._db() as db:
                        candidates = db.execute('''SELECT * FROM confirmed_category_rules
                          WHERE source='ledger' AND active=1 AND match_scope='branches'
                          AND account_scope=? AND institution_scope=? AND country_scope=?
                          AND direction_scope=? AND source_type_scope=?
                          AND matching_version=?''',
                          (tx['account'], mapping.get('institution',''),
                           _country(evidence.get('country')) or '', direction,
                           evidence.get('source_type',''), merchant_matching.MATCHING_VERSION)).fetchall()
                    for rule in candidates:
                        candidate_core = merchant_matching.core(
                            evidence.get('description',''), evidence.get('location',''))
                        with self._db() as db:
                            excluded = merchant_matching.alias_is_excluded(
                                db, rule['id'], evidence.get('description',''))
                        if merchant_matching.branch_match(rule['core'], candidate_core) and not excluded:
                            place_evidence = corroborate_branch(
                                self.merchant_index_path, rule['core'], candidate_core,
                                evidence.get('location',''), _country(evidence.get('country')))
                            if place_evidence['status'] in ('conflict','ambiguous'):
                                result.update(status='ambiguous', method='places_crosscheck',
                                              reason='places_evidence_conflicts_with_branch',
                                              places_evidence=place_evidence,
                                              match_scope='branches')
                                break
        elif source == 'samples' and baseline:
            samples=self._samples() or []
            sample_by_id={item['evidence_id']:item for item in samples}
            sample_item=sample_by_id.get(baseline[0].get('evidence_id'))
            matched=None
            if sample_item:
                with self._db() as db:
                    matched=self._confirmed_sample_rule(
                        evidence,dict(sample_item,source_hash=baseline[0]['source_hash']),db)
                    if not matched and self.merchant_index_path:
                        candidate_core=merchant_matching.core(
                            evidence.get('description',''),evidence.get('location',''))
                        candidates=db.execute('''SELECT * FROM confirmed_category_rules
                          WHERE source='samples' AND active=1 AND match_scope='branches'
                          AND source_hash=? AND country_scope=? AND direction_scope=?
                          AND source_type_scope=? AND matching_version=?''',
                          (baseline[0]['source_hash'],
                           _country(sample_item.get('country')) or '',
                           sample_item.get('amount_direction') or 'unknown',
                           sample_item.get('source_type',''),
                           merchant_matching.MATCHING_VERSION)).fetchmany(101)
                        for rule in candidates:
                            if merchant_matching.branch_match(rule['core'],candidate_core):
                                from money.merchant_index import corroborate_branch
                                place_evidence=corroborate_branch(
                                    self.merchant_index_path,rule['core'],candidate_core,
                                    sample_item.get('location',''),
                                    _country(sample_item.get('country')))
                                if place_evidence['status'] in ('conflict','ambiguous'):
                                    result.update(status='ambiguous',method='places_crosscheck',
                                                  reason='places_evidence_conflicts_with_branch',
                                                  places_evidence=place_evidence,
                                                  match_scope='branches')
                                    break
            if matched:
                result.update(status='confirmed',method=matched.get('_match_method','exact_core'),
                              reason='confirmed_category_rule',match_scope=matched['match_scope'],
                              places_evidence=matched.get('_places_evidence',
                                  {'status':'not_consulted','method':'exact_core'}),
                              rule_id=matched['id'],merchant_id=None)
        result.update(name=core or None,merchant_id=None,rule_id=matched['id'] if matched else None)
        if matched:
            result.update(status='confirmed',
                          method=matched.get('_match_method', 'exact_core'),
                          reason='confirmed_category_rule',
                          match_scope=matched['match_scope'],
                          places_evidence=matched.get('_places_evidence',
                              {'status':'not_consulted','method':'exact_core'}))
        elif result.get('status') == 'confirmed':
            result.update(status='proposed',reason='unconfirmed_in_this_context')
        return result

    def _variants(self, source, evidence, baseline):
        core=merchant_matching.core(evidence.get('description',''),evidence.get('location',''))
        variants={}
        def add(description, location, country, occurrences):
            key=(description,location,country)
            variants[key]=variants.get(key,0)+occurrences
        add(evidence.get('description',''),evidence.get('location',''),evidence.get('country'),len(baseline))
        with self._db() as db:
            aliases=db.execute('''SELECT description,core FROM confirmed_merchant_aliases
              WHERE source=? AND active=1 AND core=?''',(source,core)).fetchall()
            proposals=db.execute('''SELECT evidence,baseline FROM categorization_proposals
              WHERE source=? AND status='proposed' ''',(source,)).fetchall()
        for alias in aliases:
            add(alias['description'],'',None,0)
        for proposal in proposals:
            item=json.loads(proposal['evidence']); members=json.loads(proposal['baseline'])
            if item.get('description') == evidence.get('description') or not members: continue
            if merchant_matching.core(item.get('description',''),item.get('location',''))==core:
                add(item.get('description',''),item.get('location',''),item.get('country'),len(members))
        return [{'description':description,'location':location,'country':country,'occurrences':occurrences}
                for (description,location,country),occurrences in variants.items()]
