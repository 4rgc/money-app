#!/usr/bin/env python3
"""Evaluate merchant retrieval against a local confirmed-label CSV."""
import argparse
import csv
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from money.merchant_index import MerchantIndex  # noqa: E402
from money.retrieval_eval import retrieval_metrics  # noqa: E402


def read_examples(path, *, split=None):
    with Path(path).open(encoding='utf-8-sig', newline='') as source:
        reader = csv.DictReader(source)
        required = {'description', 'merchant_id', 'country'}
        if not reader.fieldnames or not required.issubset(reader.fieldnames):
            raise ValueError('Labels CSV must have description,merchant_id,country columns.')
        has_split = 'split' in reader.fieldnames
        if has_split and split is None:
            raise ValueError('Split-labelled input requires --split development|calibration|test.')
        examples = []
        for number, row in enumerate(reader, 2):
            if has_split and (row.get('split') or '').strip() != split:
                continue
            if 'label_status' in reader.fieldnames and (row.get('label_status') or '').strip() != 'confirmed':
                raise ValueError(f'Row {number}: evaluation labels must be confirmed.')
            country = (row.get('country') or '').strip().upper()
            if country not in {'CA', 'JP'}:
                raise ValueError(f'Row {number}: country must be CA or JP.')
            if not (row.get('description') or '').strip() or not (row.get('merchant_id') or '').strip():
                raise ValueError(f'Row {number}: description and merchant_id are required.')
            examples.append({
                'description': row['description'],
                'merchant_id': row['merchant_id'].strip(),
                'country': country,
            })
    return examples


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--index', required=True, type=Path)
    parser.add_argument('--labels', required=True, type=Path,
                        help='Local CSV with confirmed description,merchant_id,country labels.')
    parser.add_argument('--split', choices=('development', 'calibration', 'test'),
                        help='Required for split-labelled inputs; evaluates only this split.')
    args = parser.parse_args(argv)
    examples = read_examples(args.labels, split=args.split)
    with MerchantIndex(args.index) as index:
        report = retrieval_metrics(
            examples,
            lambda description, country, limit: index.candidates(description, country, limit),
        )
        report['index_metadata'] = index.metadata()
    with args.labels.open(encoding='utf-8-sig', newline='') as source:
        has_split = 'split' in (csv.DictReader(source).fieldnames or [])
    report['evaluated_split'] = args.split if has_split else 'all_confirmed_labels'
    report['sample_size'] = len(examples)
    print(json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (OSError, ValueError, RuntimeError) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
