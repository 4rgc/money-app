import io
import json
import sqlite3
import zipfile

from money.backup import Backups, OwnerLease, validate_database
from test_planning import PlanningFixture


class BackupWalTests(PlanningFixture):
    def test_download_contains_committed_wal_records_and_keeps_source_unchanged(self):
        self.assertEqual(self.ledger.db.execute('PRAGMA journal_mode=WAL').fetchone()[0], 'wal')
        self.ledger.db.execute('PRAGMA wal_autocheckpoint=0')
        reader = sqlite3.connect(self.path)
        lease = OwnerLease(self.path)
        service = Backups(self.ledger, lease)
        try:
            reader.execute('BEGIN')
            self.assertEqual(reader.execute('SELECT count(*) FROM transactions').fetchone()[0], 0)
            identifier = self.add('2026-11-01', -12345)
            self.plans.save_budget(**self.budget_payload())
            source = self.ledger.transaction_source(identifier)
            transactions = self.ledger.transactions()
            wal = self.path.with_name(self.path.name + '-wal')
            self.assertGreater(wal.stat().st_size, 0)
            self.assertEqual(reader.execute('SELECT count(*) FROM transactions').fetchone()[0], 0)

            created = service.create()
            with zipfile.ZipFile(io.BytesIO(service.download(created['download_token']))) as archive:
                manifest = json.loads(archive.read('manifest.json'))
                snapshot = self.path.parent / 'downloaded-fictional.sqlite'
                snapshot.write_bytes(archive.read('ledger.sqlite'))
            verified = validate_database(snapshot)
            self.assertEqual(verified['table_counts'], manifest['table_counts'])
            restored = sqlite3.connect(snapshot)
            try:
                self.assertEqual(restored.execute(
                    'SELECT id,amount_cents,category FROM transactions').fetchall(),
                    [(identifier, -12345, 'Dining')])
                self.assertEqual(restored.execute('SELECT count(*) FROM monthly_budgets').fetchone()[0], 1)
                self.assertEqual(restored.execute('SELECT source FROM imports').fetchall(),
                                 [tuple(row) for row in self.ledger.db.execute('SELECT source FROM imports')])
            finally:
                restored.close()
            self.assertEqual(self.ledger.transactions(), transactions)
            self.assertEqual(self.ledger.transaction_source(identifier), source)
            self.assertEqual(self.ledger.db.execute('PRAGMA journal_mode').fetchone()[0], 'wal')
        finally:
            reader.close()
            service.close()
            lease.close()
