import base64
import io
import json
import sqlite3
import threading
import zipfile
from pathlib import Path
from unittest.mock import patch

from money.backup import Backups, OwnerLease, package_snapshot, snapshot_database
from money.categorization_jobs import CategorizationJobs
from money.planning import Conflict
from money.reporting import Reporting
from money.schema import CURRENT_SCHEMA_VERSION
from test_planning import PlanningFixture


class BackupTests(PlanningFixture):
    def setUp(self):
        super().setUp()
        self.lease = OwnerLease(self.path)
        self.service = Backups(self.ledger, self.lease)

    def tearDown(self):
        self.service.close()
        self.lease.close()
        super().tearDown()

    def encoded_backup(self):
        backup = self.service.create()
        return base64.b64encode(self.service.download(backup['download_token'])).decode()

    def test_verified_snapshot_restore_recovery_copy_and_workspace_change(self):
        original = self.add('2026-11-01', -10001)
        self.plans.save_budget(**self.budget_payload())
        original_source = self.ledger.transaction_source(original)
        encoded = self.encoded_backup()
        self.add('2026-11-02', -20000)
        old_workspace = self.lease.workspace_id
        preview = self.service.preview(encoded)
        self.assertFalse(preview['migration_required'])
        operation = self.op()
        saved = self.service.restore(preview['preview_token'], operation, True)
        self.assertEqual(saved['status'], 'saved')
        self.assertNotEqual(self.lease.workspace_id, old_workspace)
        self.assertEqual(saved['receipt']['workspace_id'], self.lease.workspace_id)
        self.assertEqual(saved, self.service.status(operation))
        self.assertTrue(saved['receipt']['recovery_backup_available'])
        self.assertEqual(Reporting(self.ledger).dashboard('2026-11')['total_cents'], 10001)
        self.assertEqual(self.ledger.transaction_source(original), original_source)
        recovery = self.lease.state_dir / ('recovery-' + operation + '.sqlite')
        recovered = sqlite3.connect(recovery)
        try:
            self.assertEqual(recovered.execute('SELECT count(*) FROM transactions').fetchone()[0], 2)
        finally:
            recovered.close()
        with self.assertRaises(Conflict):
            self.service.restore(preview['preview_token'], operation, True)
        self.service.close()
        self.service = Backups(self.ledger, self.lease)
        self.assertTrue(self.service.requires_workspace)
        self.assertEqual(self.service.status(operation), saved)

    def test_cooperating_owner_lease_is_exclusive(self):
        with self.assertRaises(BlockingIOError):
            OwnerLease(self.path)

    def test_quiesce_refusal_does_not_replace_database(self):
        class BusyWorker:
            released = False
            def quiesce(self):
                return False
            def end_maintenance(self):
                self.released = True
        worker = BusyWorker()
        self.service.categorization = worker
        encoded = self.encoded_backup()
        self.add('2026-11-01', -50)
        preview = self.service.preview(encoded)
        operation = self.op()
        with self.assertRaisesRegex(Conflict, 'not exited'):
            self.service.restore(preview['preview_token'], operation, True)
        self.assertEqual(self.service.status(operation)['status'], 'refused')
        self.assertFalse(self.service.frozen)
        self.assertTrue(worker.released)
        self.assertEqual(len(self.ledger.transactions()), 1)

    def test_external_sqlite_writer_causes_refusal_before_replacement(self):
        encoded = self.encoded_backup()
        preview = self.service.preview(encoded)
        other = sqlite3.connect(self.path)
        other.execute('BEGIN IMMEDIATE')
        operation = self.op()
        try:
            with self.assertRaises(sqlite3.OperationalError):
                self.service.restore(preview['preview_token'], operation, True)
        finally:
            other.rollback()
            other.close()
        self.assertEqual(self.service.status(operation)['status'], 'refused')
        self.assertFalse(self.service.frozen)

    def test_failure_after_replacement_is_uncertain_never_automatic_rollback(self):
        preview = self.service.preview(self.encoded_backup())
        operation = self.op()
        with patch.object(self.lease, 'set_workspace', side_effect=OSError('fictional injected fault')):
            with self.assertRaises(OSError):
                self.service.restore(preview['preview_token'], operation, True)
        self.assertEqual(self.service.status(operation)['status'], 'uncertain')
        self.assertTrue(self.service.frozen)
        with self.assertRaises(Conflict):
            self.service.create()
        self.service.close()
        self.service = Backups(self.ledger, self.lease)
        self.assertTrue(self.service.frozen)
        self.assertEqual(self.service.status(operation)['status'], 'uncertain')

    def test_corrupt_checksum_traversal_and_newer_schema_reject(self):
        package = base64.b64decode(self.encoded_backup())
        with zipfile.ZipFile(io.BytesIO(package)) as archive:
            manifest = json.loads(archive.read('manifest.json'))
            database = archive.read('ledger.sqlite')
        for members in (
            [('manifest.json', json.dumps(dict(manifest, sha256='0' * 64))), ('ledger.sqlite', database)],
            [('../manifest.json', json.dumps(manifest)), ('ledger.sqlite', database)],
            [('manifest.json', json.dumps(manifest)), ('ledger.sqlite', database), ('extra', 'bad')],
        ):
            output = io.BytesIO()
            with zipfile.ZipFile(output, 'w') as archive:
                for name, content in members:
                    archive.writestr(name, content)
            with self.subTest(members=[item[0] for item in members]), self.assertRaises(ValueError):
                self.service.preview(base64.b64encode(output.getvalue()).decode())
        scratch = Path(self.temp.name) / 'newer.sqlite'
        snapshot_database(self.ledger.db, scratch)
        db = sqlite3.connect(scratch)
        db.execute('PRAGMA user_version=9999')
        db.close()
        payload, _ = package_snapshot(scratch, {'schema_version': 9999, 'table_counts': manifest['table_counts']})
        with self.assertRaisesRegex(ValueError, 'newer'):
            self.service.preview(base64.b64encode(payload).decode())
        self.assertEqual(self.service.status('e' * 32), {'status': 'absent', 'receipt': None})
        self.assertEqual(self.ledger.db.execute('PRAGMA user_version').fetchone()[0], CURRENT_SCHEMA_VERSION)

    def test_restore_preview_binds_all_current_financial_and_planning_writes(self):
        encoded = self.encoded_backup()
        preview = self.service.preview(encoded)
        self.plans.save_budget(**self.budget_payload())
        with self.assertRaisesRegex(Conflict, 'changed after'):
            self.service.restore(preview['preview_token'], self.op(), True)
        preview = self.service.preview(encoded)
        self.add('2026-11-01', -100)
        with self.assertRaisesRegex(Conflict, 'changed after'):
            self.service.restore(preview['preview_token'], self.op(), True)
        self.assertEqual(len(self.ledger.transactions()), 1)
        self.assertFalse(self.service.frozen)

    def test_older_schema_migrates_only_staging_and_preserves_upload(self):
        db_path = Path(self.temp.name) / 'old.sqlite'
        old = sqlite3.connect(db_path)
        old.executescript('''CREATE TABLE imports (
            id INTEGER PRIMARY KEY,digest TEXT UNIQUE NOT NULL,account TEXT NOT NULL,
            source TEXT NOT NULL,mapping TEXT NOT NULL);
            CREATE TABLE import_coverage(import_id INTEGER PRIMARY KEY REFERENCES imports(id),omitted_by_month TEXT);
            CREATE TABLE transactions(id INTEGER PRIMARY KEY,import_id INTEGER NOT NULL REFERENCES imports(id),
            source_row INTEGER NOT NULL,account TEXT NOT NULL,date TEXT NOT NULL,description TEXT NOT NULL,
            amount_cents INTEGER NOT NULL,category TEXT NOT NULL DEFAULT 'Uncategorized',
            kind TEXT NOT NULL DEFAULT 'unreviewed',irregular INTEGER NOT NULL DEFAULT 0,
            group_name TEXT NOT NULL DEFAULT '');
            PRAGMA user_version=1;''')
        old.close()
        raw = db_path.read_bytes()
        package, _ = package_snapshot(db_path, {
            'schema_version': 1, 'table_counts': {'imports': 0, 'import_coverage': 0, 'transactions': 0}})
        result = self.service.preview(base64.b64encode(package).decode())
        self.assertTrue(result['migration_required'])
        self.assertEqual(result['target_schema_version'], CURRENT_SCHEMA_VERSION)
        self.assertEqual(db_path.read_bytes(), raw)

    def test_worker_quiesce_checks_actual_thread_exit_and_blocks_starts(self):
        jobs = CategorizationJobs(self.path)
        event = threading.Event()
        thread = threading.Thread(target=event.wait)
        jobs._thread = thread
        thread.start()
        try:
            self.assertFalse(jobs.quiesce(timeout=.001))
            with self.assertRaisesRegex(ValueError, 'maintenance'):
                jobs.start()
            event.set()
            thread.join()
            self.assertTrue(jobs.quiesce(timeout=.001))
            jobs.end_maintenance(restored=True)
        finally:
            event.set()
            thread.join()
            jobs.close()

    def test_forged_current_version_and_missing_required_trigger_reject_before_activation(self):
        forged = Path(self.temp.name) / 'forged.sqlite'
        db = sqlite3.connect(forged)
        db.execute('CREATE TABLE unrelated(id INTEGER PRIMARY KEY)')
        db.execute(f'PRAGMA user_version={CURRENT_SCHEMA_VERSION}')
        db.close()
        content, _ = package_snapshot(forged, {'schema_version': CURRENT_SCHEMA_VERSION, 'table_counts': {'unrelated': 0}})
        with self.assertRaises(ValueError):
            self.service.preview(base64.b64encode(content).decode())
        self.assertFalse(self.service.frozen)
        valid = Path(self.temp.name) / 'missing-trigger.sqlite'
        verified = snapshot_database(self.ledger.db, valid)
        db = sqlite3.connect(valid)
        db.execute('DROP TRIGGER planning_relationship_review_guard')
        db.close()
        content, _ = package_snapshot(valid, verified)
        with self.assertRaisesRegex(ValueError, 'constraints'):
            self.service.preview(base64.b64encode(content).decode())
        self.assertEqual(self.ledger.db.execute('PRAGMA user_version').fetchone()[0], CURRENT_SCHEMA_VERSION)
        self.assertFalse(self.service.frozen)

    def test_valid_sqlite_with_noninteger_financial_amount_is_not_a_verified_application_backup(self):
        self.add('2026-11-01', -100)
        copied = Path(self.temp.name) / 'invalid-financial-value.sqlite'
        verified = snapshot_database(self.ledger.db, copied)
        db = sqlite3.connect(copied)
        db.execute("UPDATE transactions SET amount_cents='not integer cents'")
        db.commit()
        db.close()
        payload, _ = package_snapshot(copied, verified)
        with self.assertRaisesRegex(ValueError, 'financial'):
            self.service.preview(base64.b64encode(payload).decode())
        self.assertEqual(self.ledger.transactions()[0]['amount_cents'], -100)
        self.assertFalse(self.service.frozen)
