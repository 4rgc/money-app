#!/usr/bin/env python3
"""Build or roll back the replaceable SQLite merchant index."""
import argparse
import json
import math
from pathlib import Path
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from money.merchant_index import (  # noqa: E402
    MerchantIndex, activate_index, create_index, rollback_index,
)


def rows_from_parquet(connection, path, batch_size=5000):
    cursor = connection.execute('SELECT * FROM read_parquet(?)', [str(path.resolve())])
    columns = [item[0] for item in cursor.description]
    while True:
        batch = cursor.fetchmany(batch_size)
        if not batch:
            return
        for values in batch:
            yield dict(zip(columns, values))


def representative_searches(path):
    with MerchantIndex(path) as index:
        samples = index.db.execute('''
            SELECT country,canonical_name FROM merchants
            WHERE length(canonical_name) >= 3
            GROUP BY country ORDER BY country
        ''').fetchall()
        if {row['country'] for row in samples} != {'CA', 'JP'}:
            raise RuntimeError('Cannot select representative CA and JP searches.')
        results = {}
        for sample in samples:
            name = sample['canonical_name']
            exact = index.exact(name, sample['country'], 5)
            substring = index.substring(name[:3], sample['country'], 20)
            if not exact or not substring:
                raise RuntimeError(f'Representative search failed for {sample["country"]}: {name}')
            results[sample['country']] = name
        return results


def arguments(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', type=Path, help='CA/JP Overture extract Parquet file.')
    parser.add_argument('--output', type=Path, required=True, help='Active SQLite index path.')
    parser.add_argument('--rollback', action='store_true')
    parser.add_argument('--minimum-free-gb', type=float, default=12)
    parser.add_argument('--memory-limit', default='4GB')
    parser.add_argument('--threads', type=int, default=2)
    parser.add_argument('--temp-directory', type=Path)
    parser.add_argument('--max-temp-gb', type=float, default=4)
    args = parser.parse_args(argv)
    if args.rollback and args.input is not None:
        parser.error('--input cannot be used with --rollback.')
    if not args.rollback and args.input is None:
        parser.error('--input is required unless --rollback is used.')
    if (not math.isfinite(args.minimum_free_gb) or args.minimum_free_gb < 0
            or not math.isfinite(args.max_temp_gb) or args.max_temp_gb < 0):
        parser.error('space limits must be finite and non-negative.')
    if args.threads < 1:
        parser.error('--threads must be positive.')
    return args


def require_space(path, minimum_free_gb):
    free = shutil.disk_usage(path).free
    required = int(minimum_free_gb * 1024 ** 3)
    if free < required:
        raise RuntimeError(
            f'Only {free / 1024 ** 3:.1f} GiB free; require at least {minimum_free_gb:g} GiB.'
        )
    return free


def sql_literal(value):
    return "'" + str(value).replace("'", "''") + "'"


def main(argv=None):
    args = arguments(argv)
    if args.rollback:
        try:
            rollback_index(args.output)
            print('Rolled back merchant index: ' + str(args.output.resolve()))
            return 0
        except (OSError, RuntimeError) as error:
            print(str(error), file=sys.stderr)
            return 1
    try:
        import duckdb
    except ImportError:
        print('DuckDB is required. Install requirements-build.txt in .venv-build.', file=sys.stderr)
        return 2

    staging = args.output.with_name(args.output.name + '.staging')
    if staging.exists():
        print('Refusing to overwrite existing staging index: ' + str(staging), file=sys.stderr)
        return 1
    manifest_path = args.input.with_suffix(args.input.suffix + '.manifest.json')
    source_manifest = json.loads(manifest_path.read_text(encoding='utf-8')) if manifest_path.exists() else {}
    metadata = {
        'overture_release': source_manifest.get('overture_release', 'local-fixture'),
        'source_manifest': source_manifest,
    }
    connection = duckdb.connect()
    try:
        require_space(args.output.parent.resolve(), args.minimum_free_gb)
        connection.execute(f'SET memory_limit={sql_literal(args.memory_limit)}')
        connection.execute(f'SET threads={int(args.threads)}')
        temp_directory = args.temp_directory or args.output.parent / '.merchant-index-build-temp'
        temp_directory.mkdir(parents=True, exist_ok=True)
        connection.execute(f'SET temp_directory={sql_literal(temp_directory.resolve())}')
        connection.execute(f"SET max_temp_directory_size='{args.max_temp_gb:g}GB'")
        create_index(staging, rows_from_parquet(connection, args.input), metadata)
        require_space(args.output.parent.resolve(), args.minimum_free_gb)
    except Exception:
        if staging.exists():
            staging.unlink()
        raise
    finally:
        connection.close()
    try:
        # Exercise both country paths against the staged database. A failed
        # search must leave the current active index untouched.
        samples = representative_searches(staging)
        require_space(args.output.parent.resolve(), args.minimum_free_gb)
        activate_index(staging, args.output)
    except Exception:
        if staging.exists():
            staging.unlink()
        raise
    with MerchantIndex(args.output) as index:
        counts = {
            row['country']: row['count'] for row in index.db.execute(
                'SELECT country,count(*) AS count FROM merchants GROUP BY country ORDER BY country'
            )
        }
    print('Built merchant index: ' + str(args.output.resolve()))
    print('Counts: ' + ', '.join(f'{key}={value}' for key, value in counts.items()))
    print('Representative searches: ' + ', '.join(f'{key}={value}' for key, value in samples.items()))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
