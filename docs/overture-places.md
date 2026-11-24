# Overture Places merchant source

The merchant-index build is pinned to Overture Maps release `2026-10-21.0`
and its v2 Places schema. It reads only Places records with a Canadian (`CA`)
or Japanese (`JP`) address and retains the Overture feature ID, feature version,
names, source-provided brand, country/address context, basic category, taxonomy,
confidence, operating status and source provenance.

The builder validates required top-level fields before extraction and writes a
manifest with release, source URL, DuckDB version, per-country counts and
source-dataset counts. Branch records remain separate. Brand grouping is based
only on Overture's `brand` data; similar names are never treated as proof of a
shared brand. Extract row order is unspecified: DuckDB insertion-order
preservation is disabled to avoid large reorder spills; feature IDs, fields,
provenance and country filtering are unchanged.

Pinned-release verification on 2026-11-15 found 19 top-level fields and
1,638,013 Canadian plus 3,000,662 Japanese named place records after the
address-country filter.

## Reproducible build

Create the isolated build environment (not needed to run the app):

```bash
uv venv .venv-build
uv pip install --python .venv-build/bin/python -r requirements-build.txt
```

Inspect the pinned release without writing the extract:

```bash
.venv-build/bin/python scripts/build_overture_merchants.py --check
```

Build under the ignored `data/` directory:

```bash
.venv-build/bin/python scripts/build_overture_merchants.py \
  --output data/overture-ca-jp-2026-10-21.parquet \
  --minimum-free-gb 12 --memory-limit 4GB --threads 2 \
  --temp-directory data/.overture-build-temp --max-temp-gb 8
```

The extract refuses to replace an existing output without `--overwrite`,
checks free space before scanning, and bounds DuckDB memory, threads and
temporary disk use. Build the local SQLite search index from that extract:

```bash
.venv-build/bin/python scripts/build_merchant_index.py \
  --input data/overture-ca-jp-2026-10-21.parquet \
  --output data/overture-merchants.sqlite \
  --minimum-free-gb 12 --memory-limit 4GB --threads 2 \
  --temp-directory data/.merchant-index-build-temp --max-temp-gb 4
```

The index builder refuses an existing staging path. It validates the staged
database and representative CA/JP searches before atomically refreshing the
active output, leaving the previous active index untouched if validation
fails. Existing rollback behavior remains available. For a
supervised full build, also enforce a 60-minute wall-time limit per phase and
monitor free space, stopping the child process if it falls below 12 GiB.
Temporary directories are dedicated to these builds; do not remove
pre-existing directories or files unless their ownership is established.

The validated full pinned extract was about 0.4 GB and its SQLite index about
7.8 GB. Allow additional free space for DuckDB temporary files and, when
refreshing an existing index, for the staged replacement and previous active
index to coexist until validation and activation complete.

## Licensing and attribution

Overture Places combines sources distributed under CDLA Permissive 2.0,
Apache 2.0 and source-specific terms recorded in each feature's `sources`
field. Preserve the generated provenance and manifest. Before distributing a
derived merchant index, review Overture's current licensing and attribution
requirements and include the notices required by every retained provider.

- [Overture Places guide](https://docs.overturemaps.org/guides/places/)
- [Pinned-release DuckDB access](https://docs.overturemaps.org/getting-data/duckdb/)
- [Places v2 schema](https://docs.overturemaps.org/schema/reference/places/place/)
