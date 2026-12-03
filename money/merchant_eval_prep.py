"""Local-only preparation and merchant-disjoint splitting of review examples."""
import csv
import hashlib
import json
import math
import numbers
from pathlib import Path
import random
import re
import unicodedata

from money.normalization import NORMALIZATION_VERSION, normalize_description

SOURCE_COLUMNS = ('Filter', 'Date', 'Description', 'Sub-description',
                  'Status', 'Type of Transaction', 'Amount')
REVIEW_FIELDS = ('evidence_id', 'country', 'description', 'location',
                 'source_file', 'source_row', 'merchant_id', 'merchant_group_id',
                 'label_status', 'category', 'category_status')
SPLIT_FIELDS = REVIEW_FIELDS + ('split',)
COUNTRIES = {'CA', 'JP'}


def _hash(value):
    return hashlib.sha256(value.encode('utf-8')).hexdigest()


def _safe_output(path):
    path = Path(path)
    if path.exists():
        raise FileExistsError(f'Output already exists: {path}')
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def prepare(sources, output_dir):
    """Create blank-label review CSV and private manifest; never read amounts."""
    sources = list(sources)
    paths = [str(Path(path).resolve()) for _, path in sources]
    if len(paths) != len(set(paths)):
        raise ValueError('Duplicate source input.')
    for country, _ in sources:
        if not isinstance(country, str) or country.upper() not in COUNTRIES:
            raise ValueError('Country must be CA or JP.')
    output_dir = Path(output_dir)
    review_path = _safe_output(output_dir / 'review.csv')
    manifest_path = _safe_output(output_dir / 'preparation-manifest.json')
    rows, source_meta = [], []
    for country, path in sorted(sources, key=lambda item: (item[0], str(item[1]))):
        country = country.upper()
        if country not in COUNTRIES:
            raise ValueError('Country must be CA or JP.')
        path = Path(path)
        digest = hashlib.sha256()
        with path.open('rb') as raw:
            for chunk in iter(lambda: raw.read(1024 * 1024), b''):
                digest.update(chunk)
        with path.open(encoding='utf-8-sig', newline='') as source:
            reader = csv.DictReader(source)
            if not reader.fieldnames or not set(SOURCE_COLUMNS).issubset(reader.fieldnames):
                raise ValueError(f'{path}: required transaction columns are missing.')
            for number, row in enumerate(reader, 2):
                description = (row.get('Description') or '').strip()
                location = (row.get('Sub-description') or '').strip()
                if not description:
                    raise ValueError(f'{path}: row {number} has an empty description.')
                relative = path.name
                evidence_id = _hash(f'{country}\0{digest.hexdigest()}\0{number}')[:24]
                rows.append({
                    'evidence_id': evidence_id, 'country': country,
                    'description': description, 'location': location,
                    'source_file': relative, 'source_row': str(number),
                    'merchant_id': '', 'merchant_group_id': '',
                    'label_status': 'pending', 'category': '',
                    'category_status': 'pending',
                })
        source_meta.append({'country': country, 'file': path.name,
                            'sha256': digest.hexdigest()})
    with review_path.open('w', encoding='utf-8', newline='') as target:
        writer = csv.DictWriter(target, fieldnames=REVIEW_FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    manifest = {
        'format_version': 1, 'normalization_version': NORMALIZATION_VERSION,
        'sources': source_meta, 'examples': len(rows),
        'label_status_counts': {'pending': len(rows)},
        'note': 'No labels inferred. Amounts were not included in review examples.',
    }
    manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n',
                             encoding='utf-8')
    return manifest


def _read_review(path):
    with Path(path).open(encoding='utf-8-sig', newline='') as source:
        reader = csv.DictReader(source)
        legacy_fields = set(REVIEW_FIELDS) - {'category_status'}
        if not reader.fieldnames or not legacy_fields.issubset(reader.fieldnames):
            raise ValueError('Review CSV is missing required columns.')
        rows = list(reader)
    seen = set()
    for i, row in enumerate(rows, 2):
        if 'category_status' not in row:
            # Legacy sheets predate explicit category provenance. Existing
            # category text is annotation only and must not become gold.
            row['category_status'] = 'pending'
        if None in row or any(not isinstance(row.get(field), str) for field in REVIEW_FIELDS):
            raise ValueError(f'Row {i}: malformed review row.')
        for field in ('evidence_id', 'country', 'label_status', 'category_status',
                      'merchant_id', 'merchant_group_id'):
            row[field] = row[field].strip()
        if row['evidence_id'] in seen or not row['evidence_id']:
            raise ValueError(f'Row {i}: evidence_id must be non-empty and unique.')
        seen.add(row['evidence_id'])
        if row['country'] not in COUNTRIES:
            raise ValueError(f'Row {i}: country must be CA or JP.')
        if row['label_status'] not in {'pending', 'confirmed'}:
            raise ValueError(f'Row {i}: label_status must be pending or confirmed.')
        if row['category_status'] not in {'pending', 'confirmed'}:
            raise ValueError(f'Row {i}: category_status must be pending or confirmed.')
        if row['label_status'] == 'confirmed' and not all(
                row[key].strip() for key in ('description', 'merchant_id', 'merchant_group_id')):
            raise ValueError(f'Row {i}: confirmed labels require description and both merchant IDs.')
        if row['category_status'] == 'confirmed' and not row['category'].strip():
            raise ValueError(f'Row {i}: confirmed category requires a category value.')
    return rows


def _evidence_keys(description):
    normalized = normalize_description(description)
    return {re.sub(r'\s+', ' ', unicodedata.normalize('NFKC', value).casefold()).strip()
            for value in normalized.variants if value.strip()}


def finalize(review_path, output_dir, *, seed=1, ratios=(0.6, 0.2, 0.2)):
    """Export confirmed rows with deterministic globally group-disjoint splits."""
    if (isinstance(seed, bool) or not isinstance(seed, int)):
        raise ValueError('Seed must be an integer.')
    try:
        ratios = tuple(ratios)
        valid_ratios = (len(ratios) == 3 and all(
            isinstance(r, numbers.Real) and not isinstance(r, bool) and math.isfinite(r)
            and r >= 0 for r in ratios) and abs(sum(ratios) - 1) <= 1e-9)
    except (TypeError, ValueError):
        valid_ratios = False
    if not valid_ratios:
        raise ValueError('Split ratios must be three non-negative values summing to 1.')
    rows = _read_review(review_path)
    confirmed = [r for r in rows if r['label_status'] == 'confirmed']
    pending = len(rows) - len(confirmed)
    parent = list(range(len(confirmed)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(a, b):
        a, b = find(a), find(b)
        if a != b:
            parent[max(a, b)] = min(a, b)

    owners = {}
    for i, row in enumerate(confirmed):
        keys = [('group', row['merchant_group_id']),
                ('merchant', row['merchant_id'])]
        keys.extend(('evidence', key) for key in _evidence_keys(row['description']))
        for key in keys:
            if key in owners:
                union(i, owners[key])
            if key[1]:
                owners[key] = i
    components = {}
    for i, row in enumerate(confirmed):
        root = find(i)
        components.setdefault(root, []).append(row)
    # Stable component order independent of input CSV ordering.
    clusters = sorted(components.values(), key=lambda c: _hash('|'.join(sorted(
        r['merchant_group_id'] + ':' + r['merchant_id'] for r in c))))
    rng = random.Random(seed)
    rng.shuffle(clusters)
    totals = [0, 0, 0]
    assignments = []
    for cluster in clusters:
        candidates = []
        for split in range(3):
            projected = totals[:]
            projected[split] += len(cluster)
            score = sum((projected[j] - len(confirmed) * ratios[j]) ** 2
                        for j in range(3))
            candidates.append((score, split))
        split = min(candidates)[1]
        totals[split] += len(cluster)
        assignments.extend((r, ('development', 'calibration', 'test')[split])
                           for r in cluster)
    output_dir = Path(output_dir)
    data_path = _safe_output(output_dir / 'confirmed-splits.csv')
    manifest_path = _safe_output(output_dir / 'split-manifest.json')
    assignments.sort(key=lambda item: item[0]['evidence_id'])
    with data_path.open('w', encoding='utf-8', newline='') as target:
        writer = csv.DictWriter(target, fieldnames=SPLIT_FIELDS)
        writer.writeheader()
        writer.writerows({**row, 'split': split} for row, split in assignments)
    split_counts = {name: sum(split == name for _, split in assignments)
                    for name in ('development', 'calibration', 'test')}
    manifest = {
        'format_version': 1, 'normalization_version': NORMALIZATION_VERSION,
        'seed': seed, 'ratios': list(ratios), 'confirmed_examples': len(confirmed),
        'pending_excluded': pending, 'split_counts': split_counts,
        'label_status_counts': {'confirmed': len(confirmed), 'pending': pending},
        'review_csv_sha256': hashlib.sha256(Path(review_path).read_bytes()).hexdigest(),
        'note': 'Splits are global across countries; merchant and normalized-evidence components are indivisible.',
    }
    manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n',
                             encoding='utf-8')
    return manifest
