#!/usr/bin/env python3
"""Build a local CA/JP Overture Places extract with DuckDB."""
import argparse
import json
import math
import os
from pathlib import Path
import shutil
import sys
from datetime import datetime, timezone


OVERTURE_RELEASE = '2026-10-21.0'
OVERTURE_SOURCE = (
    's3://overturemaps-us-west-2/release/' + OVERTURE_RELEASE
    + '/theme=places/type=place/*'
)
MINIMUM_DUCKDB_VERSION = (2, 0, 0)
DEFAULT_MINIMUM_FREE_GB = 8
DEFAULT_MEMORY_LIMIT = '4GB'
DEFAULT_THREADS = 2
DEFAULT_MAX_TEMP_GB = 4
REQUIRED_COLUMNS = {
    'id', 'version', 'names', 'brand', 'addresses', 'basic_category',
    'taxonomy', 'confidence', 'operating_status', 'sources',
}


def sql_literal(value):
    return "'" + str(value).replace("'", "''") + "'"


def source_relation(source):
    return f"read_parquet({sql_literal(source)}, filename=true, hive_partitioning=true)"


def country_expression():
    return "list_extract(list_filter(addresses, lambda address: address.country IN ('CA', 'JP')), 1)"


def extraction_query(source):
    address = country_expression()
    return f'''SELECT
        id AS source_id,
        version AS feature_version,
        names.primary AS canonical_name,
        CAST(names AS JSON) AS names_json,
        CAST(brand AS JSON) AS brand_json,
        brand.wikidata AS brand_wikidata,
        {address}.country AS country,
        {address}.freeform AS address_freeform,
        {address}.locality AS locality,
        {address}.region AS region,
        {address}.postcode AS postcode,
        basic_category,
        CAST(taxonomy AS JSON) AS taxonomy_json,
        confidence,
        operating_status,
        CAST(sources AS JSON) AS sources_json
    FROM {source_relation(source)}
    WHERE names.primary IS NOT NULL
      AND len(list_filter(addresses, lambda address: address.country IN ('CA', 'JP'))) > 0'''


def validate_schema(connection, source):
    rows = connection.execute(f'DESCRIBE SELECT * FROM {source_relation(source)}').fetchall()
    available = {row[0] for row in rows}
    missing = REQUIRED_COLUMNS - available
    if missing:
        raise RuntimeError('Pinned Overture schema is missing: ' + ', '.join(sorted(missing)))
    return available


def output_counts(connection, relation):
    return {
        row[0]: row[1]
        for row in connection.execute(
            f'SELECT country, count(*) FROM ({relation}) GROUP BY country ORDER BY country'
        ).fetchall()
    }


def source_counts(connection, relation):
    rows = connection.execute(f'''
        SELECT json_extract_string(item.value, '$.dataset') AS dataset, count(*)
        FROM ({relation}), LATERAL json_each(sources_json) AS item
        WHERE json_extract_string(item.value, '$.dataset') IS NOT NULL
        GROUP BY dataset ORDER BY count(*) DESC, dataset
    ''').fetchall()
    return {str(dataset): count for dataset, count in rows}


def require_space(path, minimum_free_gb):
    free = shutil.disk_usage(path).free
    required = int(minimum_free_gb * 1024 ** 3)
    if free < required:
        raise RuntimeError(
            f'Only {free / 1024 ** 3:.1f} GiB free; require at least {minimum_free_gb:g} GiB.'
        )
    return free


def parse_version(version):
    try:
        return tuple(int(part) for part in version.split('.')[:3])
    except ValueError as error:
        raise RuntimeError(f'Cannot parse DuckDB version {version!r}.') from error


def build(connection, output, source, overwrite=False):
    output = output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.exists() and not overwrite:
        raise RuntimeError(f'Output already exists: {output}. Use --overwrite to replace it.')
    temporary = output.with_name(output.name + '.tmp')
    manifest = output.with_suffix(output.suffix + '.manifest.json')
    temporary_manifest = manifest.with_name(manifest.name + '.tmp')
    for path in (temporary, temporary_manifest):
        if path.exists():
            path.unlink()

    relation = extraction_query(source)
    try:
        connection.execute(
            f'COPY ({relation}) TO {sql_literal(temporary)} (FORMAT PARQUET, COMPRESSION ZSTD)'
        )
        counts = output_counts(connection, f'read_parquet({sql_literal(temporary)})')
        if set(counts) != {'CA', 'JP'} or any(count <= 0 for count in counts.values()):
            raise RuntimeError(f'Extract has invalid country counts: {counts!r}')
        metadata = {
            'format_version': 1,
            'overture_release': OVERTURE_RELEASE,
            'source': source,
            'duckdb_version': connection.execute('SELECT version()').fetchone()[0],
            'built_at_utc': datetime.now(timezone.utc).isoformat(),
            'countries': counts,
            'source_datasets': source_counts(
                connection, f'read_parquet({sql_literal(temporary)})'
            ),
            'columns': [row[0] for row in connection.execute(
                f'DESCRIBE SELECT * FROM read_parquet({sql_literal(temporary)})'
            ).fetchall()],
        }
        temporary_manifest.write_text(
            json.dumps(metadata, ensure_ascii=False, indent=2) + '\n', encoding='utf-8'
        )
        os.replace(temporary, output)
        os.replace(temporary_manifest, manifest)
        return metadata
    except Exception:
        for path in (temporary, temporary_manifest):
            if path.exists():
                path.unlink()
        raise


def arguments(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path)
    parser.add_argument('--source', default=OVERTURE_SOURCE,
                        help='Pinned Overture glob or a local Parquet fixture.')
    parser.add_argument('--check', action='store_true',
                        help='Validate DuckDB and source schema without writing an extract.')
    parser.add_argument('--overwrite', action='store_true')
    parser.add_argument('--minimum-free-gb', type=float, default=DEFAULT_MINIMUM_FREE_GB)
    parser.add_argument('--memory-limit', default=DEFAULT_MEMORY_LIMIT)
    parser.add_argument('--threads', type=int, default=DEFAULT_THREADS)
    parser.add_argument('--temp-directory', type=Path)
    parser.add_argument('--max-temp-gb', type=float, default=DEFAULT_MAX_TEMP_GB)
    args = parser.parse_args(argv)
    if not args.check and args.output is None:
        parser.error('--output is required unless --check is used.')
    if (not math.isfinite(args.minimum_free_gb) or args.minimum_free_gb < 0
            or not math.isfinite(args.max_temp_gb) or args.max_temp_gb < 0):
        parser.error('space limits must be finite and non-negative.')
    if args.threads < 1:
        parser.error('--threads must be positive.')
    return args


def main(argv=None):
    args = arguments(argv)
    try:
        import duckdb
    except ImportError:
        print('DuckDB is required. Install requirements-build.txt in .venv-build.', file=sys.stderr)
        return 2
    if parse_version(duckdb.__version__) < MINIMUM_DUCKDB_VERSION:
        print('DuckDB 2.0.0 or newer is required.', file=sys.stderr)
        return 2

    try:
        target = args.output.parent.resolve() if args.output else Path.cwd()
        target.mkdir(parents=True, exist_ok=True)
        free = require_space(target, args.minimum_free_gb)
        connection = duckdb.connect()
        try:
            connection.execute(f"SET memory_limit={sql_literal(args.memory_limit)}")
            connection.execute(f'SET threads={int(args.threads)}')
            connection.execute('SET preserve_insertion_order=false')
            temp_directory = args.temp_directory or target / '.overture-build-temp'
            temp_directory.mkdir(parents=True, exist_ok=True)
            connection.execute(f'SET temp_directory={sql_literal(temp_directory.resolve())}')
            connection.execute(f"SET max_temp_directory_size='{args.max_temp_gb:g}GB'")
            connection.execute("SET s3_region='us-west-2'")
            columns = validate_schema(connection, args.source)
            print(f'Validated Overture {OVERTURE_RELEASE}: {len(columns)} top-level columns; '
                  f'{free / 1024 ** 3:.1f} GiB free.')
            if args.check:
                counts = output_counts(connection, extraction_query(args.source))
                if set(counts) != {'CA', 'JP'} or any(count <= 0 for count in counts.values()):
                    raise RuntimeError(f'Pinned release has invalid country counts: {counts!r}')
                print('Counts: ' + ', '.join(
                    f'{country}={count}' for country, count in counts.items()
                ))
                return 0
            metadata = build(connection, args.output, args.source, args.overwrite)
        finally:
            connection.close()
        print('Built ' + str(args.output.resolve()))
        print('Counts: ' + ', '.join(f'{country}={count}' for country, count in metadata['countries'].items()))
        return 0
    except (OSError, RuntimeError, duckdb.Error) as error:
        print(str(error), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
