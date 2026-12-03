"""Restore a backup into an isolated temporary copy and prove the app can read it.

Usage: python3 scripts/restore_drill.py BACKUP
BACKUP is a package downloaded from Backup and restore (.zip) or a SQLite file
copied while the app was stopped. The original file is never modified, and the
output reports schema version and row counts only, never amounts or descriptions.
"""
import hashlib
import json
from pathlib import Path
import shutil
import sys
import tempfile
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from money.backup import validate_database  # noqa: E402
from money.ledger import Ledger  # noqa: E402
from money.schema import CURRENT_SCHEMA_VERSION  # noqa: E402


def extract(source, staging):
    target = staging / 'ledger.sqlite'
    if zipfile.is_zipfile(source):
        with zipfile.ZipFile(source) as archive:
            if sorted(archive.namelist()) != ['ledger.sqlite', 'manifest.json']:
                raise ValueError('Package must contain only manifest.json and ledger.sqlite.')
            manifest = json.loads(archive.read('manifest.json'))
            content = archive.read('ledger.sqlite')
        if hashlib.sha256(content).hexdigest() != manifest.get('sha256'):
            raise ValueError('Package digest does not match its manifest.')
        target.write_bytes(content)
        return manifest
    shutil.copyfile(source, target)
    return None


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__.strip())
    source = Path(sys.argv[1]).resolve()
    with tempfile.TemporaryDirectory(prefix='money-restore-drill-') as directory:
        staging = Path(directory)
        staging.chmod(0o700)
        manifest = extract(source, staging)
        copy = staging / 'ledger.sqlite'
        before = validate_database(copy, allow_older=True)
        # Opening the Ledger migrates an older schema; that only touches the staged copy.
        ledger = Ledger(copy)
        try:
            ledger.summary()
        finally:
            ledger.db.close()
        after = validate_database(copy)
        result = {
            'ok': True,
            'source_schema': before['schema_version'],
            'restored_schema': after['schema_version'],
            'current_schema': CURRENT_SCHEMA_VERSION,
            'manifest_checked': manifest is not None,
            'row_counts': {name: count for name, count in after['table_counts'].items() if count},
        }
        print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        print(json.dumps({'ok': False, 'error': str(error)}))
        sys.exit(1)
