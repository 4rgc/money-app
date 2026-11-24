"""Prepare a private, unlabeled local sample CSV for categorization preview."""
import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import tempfile
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from money.merchant_eval_prep import REVIEW_FIELDS, SOURCE_COLUMNS

EXTRA_FIELDS = ('source_type', 'amount_direction')
FIELDS = REVIEW_FIELDS + EXTRA_FIELDS
MAX_BYTES = 20 * 1024 * 1024
MAX_ROWS = 10_000
MAX_TEXT = 500


def _digest(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def prepare(canada, japan, output):
    inputs = [('CA', Path(canada)), ('JP', Path(japan))]
    output = Path(output)
    manifest_path = output.with_name(output.stem + '-manifest.json')
    if len(set(p for _, p in inputs)) != 2:
        raise ValueError('Duplicate source input.')
    if output.resolve() in [p.resolve() for _, p in inputs] or manifest_path.resolve() in [p.resolve() for _, p in inputs]:
        raise ValueError('Output cannot be a source input.')
    if output.exists() or manifest_path.exists():
        raise FileExistsError('Categorization sample output already exists.')

    rows, sources = [], []
    for country, path in inputs:
        if not path.is_file() or path.stat().st_size > MAX_BYTES:
            raise ValueError('Source file is unavailable or exceeds size limit.')
        sha = _digest(path)
        count = 0
        try:
            with path.open(encoding='utf-8-sig', newline='') as stream:
                reader = csv.DictReader(stream)
                if not reader.fieldnames or not set(SOURCE_COLUMNS).issubset(reader.fieldnames):
                    raise ValueError('Source headers are invalid.')
                for number, row in enumerate(reader, 2):
                    count += 1
                    if count > MAX_ROWS or None in row or any(not isinstance(v, str) for v in row.values()):
                        raise ValueError('Source rows are invalid or exceed row limit.')
                    description = row['Description']
                    location = row['Sub-description'] or ''
                    source_type = row['Type of Transaction']
                    if (not description.strip() or len(description) > MAX_TEXT
                            or len(location) > MAX_TEXT or len(source_type) > 100):
                        raise ValueError('Source text is invalid or exceeds text limit.')
                    evidence_id = hashlib.sha256(
                        f'{country}\0{sha}\0{number}'.encode()).hexdigest()[:24]
                    rows.append(dict(
                        evidence_id=evidence_id, country=country,
                        description=description, location=location,
                        source_file=path.name, source_row=str(number),
                        merchant_id='', merchant_group_id='', label_status='pending',
                        category='', category_status='pending',
                        source_type=source_type, amount_direction='unknown',
                    ))
        except (UnicodeError, csv.Error):
            raise ValueError('Source CSV could not be read.') from None
        sources.append({'country': country, 'file': path.name, 'sha256': sha, 'rows': count})

    manifest = {
        'format_version': 1,
        'sources': sources,
        'rows': len(rows),
        'country_counts': {country: sum(row['country'] == country for row in rows)
                           for country in ('CA', 'JP')},
        'note': 'Labels are pending; source_type is weak evidence; amount_direction is unknown.',
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    staged = []
    created = []
    try:
        for destination, writer_fn in (
            (output, lambda stream: _write_csv(stream, rows)),
            (manifest_path, lambda stream: stream.write(json.dumps(manifest, sort_keys=True, indent=2) + '\n')),
        ):
            fd, name = tempfile.mkstemp(prefix='.categorization-', dir=output.parent)
            staged.append(Path(name))
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, 'w', encoding='utf-8', newline='') as stream:
                writer_fn(stream)
        for temp, destination in zip(staged, (output, manifest_path)):
            os.link(temp, destination)
            created.append(destination)
    except Exception:
        for path in created:
            path.unlink(missing_ok=True)
        raise
    finally:
        for path in staged:
            path.unlink(missing_ok=True)
    return manifest


def _write_csv(stream, rows):
    writer = csv.DictWriter(stream, fieldnames=FIELDS, lineterminator='\n')
    writer.writeheader()
    writer.writerows(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--canada', default='canada_sample.csv')
    parser.add_argument('--japan', default='japan_sample.csv')
    parser.add_argument('--output', default='data/categorization/samples.csv')
    args = parser.parse_args()
    try:
        manifest = prepare(args.canada, args.japan, args.output)
    except (OSError, ValueError):
        parser.error('Could not prepare categorization sample; check inputs and output availability.')
    print(json.dumps({'rows': manifest['rows'], 'country_counts': manifest['country_counts'],
                      'source_hashes': [source['sha256'] for source in manifest['sources']],
                      'labels': 'pending', 'output': args.output,
                      'permissions': '0600'}, sort_keys=True))


if __name__ == '__main__':
    main()
