# Local merchant evaluation preparation

Evaluation preparation is local-only. Source statements and review labels belong
under ignored `data/`; never commit them or send transaction text to a remote
service. The tool reads descriptions and sub-descriptions only; it does not
copy amounts. Source CSVs are immutable.

```sh
python3 scripts/prepare_merchant_evaluation.py prepare \
  --canada canada_sample.csv --japan japan_sample.csv
```

This creates `data/merchant-evaluation/review.csv` with stable source-derived
evidence IDs, source file/row references, country, description and location.
Merchant and merchant-group labels are blank; every row is pending. The
category column is an unverified annotation unless `category_status` is
explicitly set to `confirmed`; only confirmed category annotations may serve
as category-accuracy gold labels.
Review and explicitly confirm identity labels in the local browser screen below,
not by editing CSV cells or looking up opaque IDs. A merchant group denotes the
same identity only when you know the records share it. No retrieval candidate is
a gold label. Category confirmation is optional and separate. The original
prepared source CSV is immutable; browser decisions persist in the separate
review SQLite workspace.

### Local browser review

Start the opt-in screen with a separate SQLite review workspace:

```sh
python3 -m money.server \
  --review-labels data/merchant-evaluation/review.csv \
  --review-db data/merchant-evaluation/review.sqlite \
  --merchant-index /path/to/local-merchant-index.sqlite
```

The index is optional. Without an available index, candidates are not fabricated;
reviewers can save a known merchant name for later linking or mark a group
uncertain, but a name without an exact local-index identity is not retrieval
gold. The screen groups repeated identical evidence, paginates it, and requires
an explicit action. Search by merchant name to find the correct identity outside
the initial ten suggestions; absence from those suggestions (or an unavailable
index) does not establish that no merchant exists. Similar names never establish
a shared brand. Selecting an existing human-known identity is optional and is
appropriate only when the reviewer knows the records share that identity. No
action assigns a spending category or changes the transaction ledger.

Use the local browser to make explicit identity confirmations; no CSV editing,
opaque-ID lookup, or user-run CLI command is required. The **Download confirmed
labels CSV** button is an optional backup/export, not a prerequisite for
finishing review. Tell the agent when browser review is complete; it can export
from the persistent local workspace, create splits, and run evaluation locally.
The original prepared CSV remains all-pending and must not be passed to
`finalize` as if it contained the browser decisions.

To back up the persistent review state, stop the app and copy
`data/merchant-evaluation/review.sqlite` and the unchanged prepared
`data/merchant-evaluation/review.csv` together to a private location. The
workspace checks the source-file fingerprint at startup; retain the matching
source CSV when restoring it. The public merchant index is optional/rebuildable.
The downloaded confirmed-labels CSV is only an evaluation export, not a full
workspace backup; it may omit unlinked names and review provenance.

The optional downloaded export is named `confirmed-merchant-labels.csv` by the
browser. To split that export manually, use its actual path and a fresh output
directory:

```sh
python3 scripts/prepare_merchant_evaluation.py finalize \
  --review "$HOME/Downloads/confirmed-merchant-labels.csv" \
  --output-dir data/merchant-evaluation/splits --seed 1
```

Finalization does not overwrite existing outputs. Choose a new output directory
or move prior outputs aside yourself. Search local merchant names when the
correct identity is outside the initial suggestions; those suggestions are
limited and are not evidence of retrieval coverage. If the exact location or
branch identity is uncertain, skip/mark uncertain rather than guessing. The
export contains only explicit identity confirmations as gold; pending and
uncertain groups remain pending. Retrieval features or candidate presence are
not accuracy measurements, and browser review alone does not complete task 3.5
or task 3.10.

When the browser review is complete, split the downloaded/exported confirmed
labels (not the unchanged all-pending prepared source). Pending rows are excluded
and counted. Confirmed examples are split globally across CA and JP into
development/calibration/test, approximately 60/20/20.
Same merchant IDs, group IDs, or overlapping deterministic normalized evidence
are joined into indivisible components, including across countries. This avoids
leakage even where multiple group IDs were assigned to equivalent evidence.
Small or connected datasets may not attain the target ratios. Splits are
deterministic for the same labels and seed, independent of CSV row ordering.
Both stages write manifests with source/input hashes, versions, counts, seed
and label status. Manifests contain no transaction descriptions.

Evaluate the held-out test split only after confirming its labels and building
the local merchant index:

```sh
python3 scripts/evaluate_merchant_retrieval.py \
  --index /path/to/local-merchant-index.sqlite \
  --labels data/merchant-evaluation/confirmed-splits.csv \
  --split test
```

The report records `evaluated_split`, total `sample_size`, and CA/JP sample
sizes. Split-labelled files require an explicit split; pending rows are
rejected. Legacy confirmed-label CSVs containing only `description`,
`merchant_id`, and `country` remain supported and are reported as
`all_confirmed_labels`.

The sample datasets have no confirmed merchant truth. Preparation does not
complete retrieval evaluation task 3.5: confirm adequate labels and evaluate
the held-out test set before making accuracy claims. Provisional description
clusters are not merchant-disjoint evidence.
