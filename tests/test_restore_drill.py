import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from money.backup import package_snapshot, snapshot_database
from money.ledger import Ledger

ROOT = Path(__file__).resolve().parents[1]
DRILL = ROOT / 'scripts' / 'restore_drill.py'


class RestoreDrillTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)
        ledger = Ledger(self.dir / 'fictional.sqlite')
        try:
            preview = ledger.preview('Date,Description,Amount\n2026-01-02,Fictional grocer,-12.34\n',
                                     'Fictional checking',
                                     {'date': 'Date', 'description': 'Description', 'amount': 'Amount',
                                      'date_format': '%Y-%m-%d', 'expense_positive': False})
            ledger.commit(preview['token'], [0])
            snapshot = self.dir / 'snapshot.sqlite'
            verified = snapshot_database(ledger.db, snapshot)
            package, _ = package_snapshot(snapshot, verified)
        finally:
            ledger.db.close()
        self.package = self.dir / 'backup.money-backup'
        self.package.write_bytes(package)

    def tearDown(self):
        self.temp.cleanup()

    def drill(self, path):
        return subprocess.run([sys.executable, str(DRILL), str(path)], capture_output=True, text=True, cwd=ROOT)

    def test_restores_a_package_into_a_staged_copy(self):
        before = self.package.read_bytes()
        result = self.drill(self.package)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertTrue(report['manifest_checked'])
        self.assertEqual(report['row_counts']['transactions'], 1)
        self.assertNotIn('Fictional grocer', result.stdout)
        self.assertEqual(self.package.read_bytes(), before)

    def test_rejects_a_truncated_package(self):
        truncated = self.dir / 'truncated.money-backup'
        truncated.write_bytes(self.package.read_bytes()[:3000])
        result = self.drill(truncated)
        self.assertEqual(result.returncode, 1)
        self.assertFalse(json.loads(result.stdout)['ok'])


if __name__ == '__main__':
    unittest.main()
