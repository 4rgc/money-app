"""Verified local snapshots and restore activation by the owning server."""
import base64
import binascii
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import secrets
import re
import sqlite3
import stat
import tempfile
import time
import uuid
import zipfile
from datetime import datetime, timezone

from money.planning import Conflict, canonical, operation_id, unique_json_object
from money.schema import CURRENT_SCHEMA_VERSION, migrate


MAX_PACKAGE_BYTES = 64 * 1024 * 1024
MAX_UPLOAD_JSON_BYTES = (MAX_PACKAGE_BYTES + 2) // 3 * 4 + 1024
TOKEN_LIFETIME = 900


def _atomic_json(path, value):
    temporary = path.with_name(path.name + '.' + secrets.token_hex(8))
    try:
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, 'w') as stream:
            stream.write(canonical(value))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        temporary.unlink(missing_ok=True)


class OwnerLease:
    """Cooperating servers share one canonical database ownership lease."""
    def __init__(self, path):
        self.path = Path(path).resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        lock = self.path.with_name(self.path.name + '.owner.lock')
        self.fd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        self.held = False
        try:
            info = os.fstat(self.fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
                raise ValueError('Database owner lease is not a private regular file.')
            fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.held = True
            self.state_dir = self.path.with_name(self.path.name + '.owner-state')
            self.state_dir.mkdir(mode=0o700, exist_ok=True)
            info = self.state_dir.lstat()
            if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
                raise ValueError('Database owner state must be a private owned directory.')
            os.chmod(self.state_dir, 0o700)
            workspace_file = self.state_dir / 'workspace.json'
            if workspace_file.exists():
                metadata = json.loads(workspace_file.read_text())
                self.workspace_id = uuid.UUID(metadata['workspace_id']).hex
            else:
                self.workspace_id = uuid.uuid4().hex
                _atomic_json(workspace_file, {'workspace_id': self.workspace_id})
        except Exception:
            self.close()
            raise

    def close(self):
        if getattr(self, 'fd', None) is not None:
            os.close(self.fd)
            self.fd = None
        self.held = False

    def set_workspace(self, identifier):
        if not self.held:
            raise Conflict('Database ownership is unavailable.')
        _atomic_json(self.state_dir / 'workspace.json', {'workspace_id': identifier})
        self.workspace_id = identifier


def validate_database(path, allow_older=False):
    db = sqlite3.connect(f'file:{path.as_posix()}?mode=ro', uri=True)
    try:
        db.execute('PRAGMA trusted_schema=OFF')
        version = db.execute('PRAGMA user_version').fetchone()[0]
        if not 1 <= version <= CURRENT_SCHEMA_VERSION:
            raise ValueError('Backup schema is unrecognized or newer than this application.')
        if not allow_older and version != CURRENT_SCHEMA_VERSION:
            raise ValueError('Backup does not match the current schema.')
        if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
            raise ValueError('Backup database integrity check failed.')
        if db.execute('PRAGMA foreign_key_check').fetchone():
            raise ValueError('Backup database foreign key check failed.')
        from money.schema import _validate_foundation
        _validate_foundation(db)
        tables = [row[0] for row in db.execute("""SELECT name FROM sqlite_master
            WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name""")]
        if version == CURRENT_SCHEMA_VERSION:
            expected = sqlite3.connect(':memory:')
            try:
                migrate(expected)
                expected_tables = {row[0] for row in expected.execute("""SELECT name FROM sqlite_master
                    WHERE type='table' AND name NOT LIKE 'sqlite_%'""")}
                if set(tables) != expected_tables:
                    raise ValueError('Backup tables do not match the application schema.')
                for table in expected_tables:
                    if list(db.execute(f'PRAGMA table_info("{table}")')) != list(
                            expected.execute(f'PRAGMA table_info("{table}")')):
                        raise ValueError('Backup columns do not match the application schema.')
                    if list(db.execute(f'PRAGMA foreign_key_list("{table}")')) != list(
                            expected.execute(f'PRAGMA foreign_key_list("{table}")')):
                        raise ValueError('Backup relationships do not match the application schema.')
                    if table not in ('imports', 'import_coverage', 'transactions'):
                        actual_sql = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
                                                (table,)).fetchone()[0]
                        expected_sql = expected.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
                                                        (table,)).fetchone()[0]
                        if re.sub(r'\s+', '', actual_sql) != re.sub(r'\s+', '', expected_sql):
                            raise ValueError('Backup table constraints do not match the application schema.')
                expected_objects = {(row[0], row[1], row[2]) for row in expected.execute(
                    "SELECT type,name,sql FROM sqlite_master WHERE type IN ('trigger','index') AND sql IS NOT NULL")}
                actual_objects = {(row[0], row[1], row[2]) for row in db.execute(
                    "SELECT type,name,sql FROM sqlite_master WHERE type IN ('trigger','index') AND sql IS NOT NULL")}
                if expected_objects != actual_objects:
                    raise ValueError('Backup constraints do not match the application schema.')
                _validate_financial_rows(db)
            finally:
                expected.close()
        counts = {table: db.execute('SELECT count(*) FROM "' + table.replace('"', '""') + '"').fetchone()[0]
                  for table in tables}
        return {'schema_version': version, 'table_counts': counts}
    except sqlite3.Error:
        raise ValueError('Backup is not a valid application database.') from None
    finally:
        db.close()


def _validate_financial_rows(db):
    if db.execute('''SELECT 1 FROM transactions WHERE typeof(amount_cents)!='integer'
        OR amount_cents NOT BETWEEN -9007199254740991 AND 9007199254740991
        OR kind NOT IN ('expense','income','unreviewed','transfer','investment','contribution')
        OR irregular NOT IN (0,1) OR transfer_intent NOT IN (0,1) OR paypal_transfer_intent NOT IN (0,1)
        OR typeof(review_version)!='integer' OR review_version<0 LIMIT 1''').fetchone():
        raise ValueError('Backup financial records contain invalid amounts or review fields.')
    for row in db.execute('SELECT date FROM transactions'):
        try:
            if datetime.strptime(row[0], '%Y-%m-%d').date().isoformat() != row[0]:
                raise ValueError()
        except (TypeError, ValueError):
            raise ValueError('Backup financial records contain invalid calendar dates.') from None
    if db.execute('''SELECT 1 FROM reimbursement_allocations a
        JOIN transactions incoming ON incoming.id=a.incoming_transaction_id
        JOIN transactions original ON original.id=a.expense_transaction_id
        WHERE typeof(a.amount_cents)!='integer' OR a.amount_cents<=0 OR incoming.amount_cents<=0
          OR incoming.kind NOT IN ('expense','income','unreviewed') OR incoming.transfer_intent!=0
          OR incoming.paypal_transfer_intent!=0 OR original.amount_cents>=0 OR original.kind!='expense'
          OR original.transfer_intent!=0 OR original.paypal_transfer_intent!=0 LIMIT 1''').fetchone():
        raise ValueError('Backup financial reimbursement relationships are invalid.')
    for field in ('incoming_transaction_id', 'expense_transaction_id'):
        sign = '' if field == 'incoming_transaction_id' else '-'
        if db.execute(f'''SELECT 1 FROM reimbursement_allocations a JOIN transactions t ON t.id=a.{field}
            GROUP BY a.{field} HAVING sum(a.amount_cents)>{sign}t.amount_cents LIMIT 1''').fetchone():
            raise ValueError('Backup financial reimbursement capacity is invalid.')
    if db.execute('''SELECT 1 FROM recurring_charges c JOIN recurring_obligations o ON o.id=c.obligation_id
        JOIN transactions t ON t.id=c.transaction_id WHERE t.kind!='expense' OR t.amount_cents>=0
        OR t.irregular!=0 OR t.transfer_intent!=0 OR t.paypal_transfer_intent!=0
        OR t.category!=o.category LIMIT 1''').fetchone():
        raise ValueError('Backup financial recurring relationships are invalid.')


def snapshot_database(connection, destination):
    page_size = connection.execute('PRAGMA page_size').fetchone()[0]
    if connection.execute('PRAGMA page_count').fetchone()[0] * page_size > MAX_PACKAGE_BYTES:
        raise ValueError('Database exceeds the 64 MiB browser backup limit. Use a verified offline backup.')
    descriptor = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.close(descriptor)
    target = sqlite3.connect(destination)
    deadline = time.monotonic() + 5
    def progress(status, remaining, total):
        if time.monotonic() > deadline:
            raise Conflict('Database snapshot could not finish within its local lock deadline.')
        if total * page_size > MAX_PACKAGE_BYTES:
            raise ValueError('Database exceeds the 64 MiB browser backup limit.')
    try:
        connection.backup(target, pages=256, progress=progress, sleep=.01)
    except Exception:
        target.close()
        Path(destination).unlink(missing_ok=True)
        raise
    finally:
        target.close()
    os.chmod(destination, 0o600)
    return validate_database(destination)


def package_snapshot(path, verified, workspace_id=None):
    if path.stat().st_size > MAX_PACKAGE_BYTES:
        raise ValueError('Database exceeds the 64 MiB browser backup limit. Use a verified offline backup.')
    content = path.read_bytes()
    manifest = {'format_version': 1, 'schema_version': verified['schema_version'],
                'sha256': hashlib.sha256(content).hexdigest(), 'size_bytes': len(content),
                'created_at': datetime.now(timezone.utc).isoformat(),
                'table_counts': verified['table_counts'], 'application_id': 'money-app',
                'workspace_id': workspace_id}
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_STORED) as archive:
        archive.writestr('manifest.json', canonical(manifest))
        archive.writestr('ledger.sqlite', content)
    payload = output.getvalue()
    if len(payload) > MAX_PACKAGE_BYTES:
        raise ValueError('Backup package exceeds the 64 MiB supported size. Use an offline database backup.')
    return payload, manifest


class Backups:
    def __init__(self, ledger, lease, categorization=None):
        if not lease.held:
            raise Conflict('Backup service requires verified server ownership.')
        filename = ledger.db.execute('PRAGMA database_list').fetchone()[2]
        if not filename or Path(filename).resolve() != lease.path:
            raise Conflict('Database connection does not match the verified owner lease.')
        self.ledger = ledger
        self.lease = lease
        self.categorization = categorization
        self.storage = tempfile.TemporaryDirectory(prefix='session-', dir=lease.state_dir)
        self.directory = Path(self.storage.name)
        self.downloads = {}
        self.previews = {}
        self.frozen = any(self._load_receipt(path)['status'] in ('pending', 'uncertain')
                          for path in lease.state_dir.glob('restore-*.json'))
        self.requires_workspace = any(self._load_receipt(path)['status'] == 'saved'
                                      for path in lease.state_dir.glob('restore-*.json'))

    @property
    def workspace_id(self):
        return self.lease.workspace_id

    def close(self):
        self.storage.cleanup()

    @staticmethod
    def _load_receipt(path):
        return json.loads(path.read_text())

    def _expiry(self):
        now = time.monotonic()
        for collection in (self.downloads, self.previews):
            for key, item in list(collection.items()):
                if item['expires'] < now:
                    item['path'].unlink(missing_ok=True)
                    del collection[key]

    def create(self):
        if self.frozen:
            raise Conflict('Restore outcome is unresolved; backup creation is paused.')
        self._expiry()
        if len(self.downloads) >= 3:
            raise ValueError('At most three backup downloads may be pending. Download or wait for expiry.')
        token = secrets.token_hex(32)
        snapshot = self.directory / (token + '.sqlite')
        try:
            verified = snapshot_database(self.ledger.db, snapshot)
            package, manifest = package_snapshot(snapshot, verified, self.workspace_id)
            destination = self.directory / (token + '.money-backup')
            destination.write_bytes(package)
            os.chmod(destination, 0o600)
        finally:
            snapshot.unlink(missing_ok=True)
        self.downloads[token] = {'path': destination, 'expires': time.monotonic() + TOKEN_LIFETIME}
        return {'manifest': manifest, 'download_token': token,
                'filename': 'money-backup.money-backup', 'max_package_bytes': MAX_PACKAGE_BYTES}

    def download(self, token):
        self._expiry()
        if not isinstance(token, str) or token not in self.downloads:
            raise ValueError('Backup download token is unavailable or expired.')
        return self.downloads[token]['path'].read_bytes()

    def recovery_download(self, identifier):
        operation_id(identifier)
        receipt_path = self.lease.state_dir / ('restore-' + identifier + '.json')
        if not receipt_path.exists():
            raise ValueError('Restore recovery copy is unavailable.')
        stored = self._load_receipt(receipt_path)
        expected = 'recovery-' + identifier + '.sqlite'
        if (not stored['receipt'].get('recovery_backup_available')
                or stored.get('recovery_file') != expected):
            raise ValueError('Restore recovery copy is unavailable.')
        recovery = self.lease.state_dir / expected
        if not recovery.is_file() or recovery.is_symlink():
            raise ValueError('Restore recovery copy is unavailable.')
        verified = validate_database(recovery, allow_older=True)
        return package_snapshot(recovery, verified, stored.get('previous_workspace_id'))[0]

    def preview(self, encoded):
        if self.frozen:
            raise Conflict('Restore outcome is unresolved; another restore cannot start.')
        self._expiry()
        if len(self.previews) >= 3:
            raise ValueError('At most three restore previews may be pending.')
        if not isinstance(encoded, str) or len(encoded) > (MAX_PACKAGE_BYTES + 2) // 3 * 4:
            raise ValueError('Restore upload exceeds the 64 MiB package limit.')
        try:
            content = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise ValueError('Restore upload must be valid base64.') from None
        if not content or len(content) > MAX_PACKAGE_BYTES:
            raise ValueError('Restore upload is empty or exceeds the 64 MiB package limit.')
        token = secrets.token_hex(32)
        staging = self.directory / (token + '.sqlite')
        try:
            with zipfile.ZipFile(io.BytesIO(content)) as archive:
                members = archive.infolist()
                if (len(members) != 2 or {item.filename for item in members} != {'manifest.json', 'ledger.sqlite'}
                        or any(item.flag_bits & 1 or item.compress_type != zipfile.ZIP_STORED for item in members)
                        or archive.getinfo('manifest.json').file_size > 65536
                        or archive.getinfo('ledger.sqlite').file_size > MAX_PACKAGE_BYTES):
                    raise ValueError('Backup package must contain only the bounded manifest and SQLite snapshot.')
                manifest = json.loads(archive.read('manifest.json'), object_pairs_hook=unique_json_object)
                database = archive.read('ledger.sqlite')
            if (not isinstance(manifest, dict) or manifest.get('format_version') != 1
                    or manifest.get('application_id') != 'money-app'
                    or type(manifest.get('size_bytes')) is not int
                    or manifest['size_bytes'] != len(database)
                    or manifest.get('sha256') != hashlib.sha256(database).hexdigest()):
                raise ValueError('Backup manifest or checksum does not match its database.')
            source_workspace = manifest.get('workspace_id')
            if source_workspace is not None:
                if not isinstance(source_workspace, str) or uuid.UUID(source_workspace).hex != source_workspace:
                    raise ValueError('Backup source workspace identity is invalid.')
            staging.write_bytes(database)
            os.chmod(staging, 0o600)
            verified = validate_database(staging, allow_older=True)
            if (manifest.get('schema_version') != verified['schema_version']
                    or manifest.get('table_counts') != verified['table_counts']):
                raise ValueError('Backup schema or counts do not match its manifest.')
            original_version = verified['schema_version']
            if original_version < CURRENT_SCHEMA_VERSION:
                db = sqlite3.connect(staging)
                try:
                    db.execute('PRAGMA trusted_schema=OFF')
                    db.execute('PRAGMA foreign_keys=ON')
                    migrate(db)
                finally:
                    db.close()
            verified = validate_database(staging)
        except (zipfile.BadZipFile, UnicodeError, json.JSONDecodeError, sqlite3.Error, KeyError, RuntimeError):
            staging.unlink(missing_ok=True)
            raise ValueError('Backup package validation failed.') from None
        except Exception:
            staging.unlink(missing_ok=True)
            raise
        self.previews[token] = {'path': staging, 'expires': time.monotonic() + TOKEN_LIFETIME,
                                'manifest': manifest, 'verified': verified,
                                'sha256': hashlib.sha256(staging.read_bytes()).hexdigest(),
                                'workspace_id': self.workspace_id, 'baseline': self._fingerprint()}
        return {'preview_token': token, 'manifest': manifest,
                'target_schema_version': CURRENT_SCHEMA_VERSION,
                'migration_required': original_version < CURRENT_SCHEMA_VERSION,
                'max_package_bytes': MAX_PACKAGE_BYTES,
                'ownership_notice': 'Cooperating server ownership and SQLite writer locks are checked. External readers cannot be proven absent.'}

    def _fingerprint(self):
        digest = hashlib.sha256()
        db = self.ledger.db
        owns_transaction = not db.in_transaction
        if owns_transaction:
            db.execute('BEGIN')
        try:
            digest.update(str(db.execute('PRAGMA user_version').fetchone()[0]).encode())
            for statement in db.iterdump():
                digest.update(statement.encode())
                digest.update(b'\n')
        finally:
            if owns_transaction:
                db.rollback()
        return digest.hexdigest()

    def status(self, identifier):
        operation_id(identifier)
        path = self.lease.state_dir / ('restore-' + identifier + '.json')
        if not path.exists():
            return {'status': 'absent', 'receipt': None}
        stored = self._load_receipt(path)
        return {'status': stored['status'], 'receipt': stored['receipt']}

    def restore(self, preview_token, identifier, confirm):
        operation_id(identifier)
        if confirm is not True:
            raise ValueError('Explicit restore confirmation is required.')
        if self.frozen:
            raise Conflict('Restore outcome is unresolved; check its saved status.')
        if not self.lease.held:
            raise Conflict('Cannot restore without the database owner lease.')
        if self.status(identifier)['status'] != 'absent':
            raise Conflict('Restore operation already exists; check its saved status.')
        self._expiry()
        if not isinstance(preview_token, str) or preview_token not in self.previews:
            raise ValueError('Restore preview is unavailable or expired.')
        preview = self.previews[preview_token]
        if hashlib.sha256(preview['path'].read_bytes()).hexdigest() != preview['sha256']:
            raise ValueError('Restore staging changed. Upload and preview again.')
        if preview['workspace_id'] != self.workspace_id or preview['baseline'] != self._fingerprint():
            raise Conflict('Current ledger changed after restore preview. Preview the backup again.')
        receipt_path = self.lease.state_dir / ('restore-' + identifier + '.json')
        receipt = {'operation_id': identifier, 'workspace_id': None,
                   'manifest': preview['manifest'], 'recovery_backup_available': False}
        state = {'status': 'pending', 'receipt': receipt, 'previous_workspace_id': self.workspace_id}
        self.frozen = True
        replaced = False
        closed = False
        try:
            _atomic_json(receipt_path, state)
            if self.categorization is not None and not self.categorization.quiesce():
                raise Conflict('Categorization worker has not exited. Restore was refused; no database was replaced.')
            self.ledger.db.execute('PRAGMA busy_timeout=250')
            self.ledger.db.execute('BEGIN EXCLUSIVE')
            if preview['baseline'] != self._fingerprint():
                raise Conflict('Current ledger changed while stopping work. Preview the backup again.')
            self.ledger.db.rollback()
            recovery = self.lease.state_dir / ('recovery-' + identifier + '.sqlite')
            snapshot_database(self.ledger.db, recovery)
            with recovery.open('rb') as stream:
                os.fsync(stream.fileno())
            receipt['recovery_backup_available'] = True
            state['recovery_file'] = recovery.name
            _atomic_json(receipt_path, state)
            self.ledger.db.execute('BEGIN EXCLUSIVE')
            if preview['baseline'] != self._fingerprint():
                raise Conflict('Current ledger changed before activation. Preview the backup again.')
            self.ledger.db.rollback()
            journal = self.ledger.db.execute('PRAGMA journal_mode=DELETE').fetchone()[0]
            if journal.lower() != 'delete':
                raise Conflict('Database journal could not be made safe for replacement.')
            self.ledger.db.close()
            closed = True
            self.ledger.previews.clear()
            with preview['path'].open('rb') as stream:
                os.fsync(stream.fileno())
            os.replace(preview['path'], self.lease.path)
            replaced = True
            directory = os.open(self.lease.path.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
            from money.ledger import Ledger
            reopened = Ledger(self.lease.path, merchant_index_path=self.ledger.merchant_index_path)
            self.ledger.db = reopened.db
            closed = False
            if self.categorization is not None:
                self.categorization.end_maintenance(restored=True)
            new_workspace = uuid.uuid4().hex
            self.lease.set_workspace(new_workspace)
            receipt['workspace_id'] = new_workspace
            state['status'] = 'saved'
            _atomic_json(receipt_path, state)
            del self.previews[preview_token]
            self.frozen = False
            self.requires_workspace = True
            return self.status(identifier)
        except Exception:
            if replaced or closed:
                state['status'] = 'uncertain'
                _atomic_json(receipt_path, state)
            else:
                self.ledger.db.rollback()
                self.ledger.db.execute('PRAGMA busy_timeout=5000')
                state['status'] = 'refused'
                _atomic_json(receipt_path, state)
                self.frozen = False
                if self.categorization is not None:
                    self.categorization.end_maintenance()
            raise
