#!/usr/bin/env python3
"""Prepare local merchant-review examples or split explicitly confirmed labels."""
import argparse
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from money.merchant_eval_prep import finalize, prepare  # noqa: E402


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    prep = commands.add_parser('prepare')
    prep.add_argument('--canada', type=Path, required=True)
    prep.add_argument('--japan', type=Path, required=True)
    prep.add_argument('--output-dir', type=Path, default=Path('data/merchant-evaluation'))
    split = commands.add_parser('finalize')
    split.add_argument('--review', type=Path, required=True)
    split.add_argument('--output-dir', type=Path, default=Path('data/merchant-evaluation'))
    split.add_argument('--seed', type=int, default=1)
    args = parser.parse_args(argv)
    if args.command == 'prepare':
        result = prepare([('CA', args.canada), ('JP', args.japan)], args.output_dir)
    else:
        result = finalize(args.review, args.output_dir, seed=args.seed)
    # Aggregate-only output: never print descriptions, labels or row data.
    print(f"Prepared/exported {result.get('examples', result.get('confirmed_examples'))} "
          f"examples; pending excluded: {result.get('pending_excluded', 0)}.")
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (OSError, ValueError) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
