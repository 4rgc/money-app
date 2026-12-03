# Merchant matching POC

This isolated, local-only prototype forms **provisional** merchant clusters from descriptions. It is an experiment, not production integration, retrieval gold, a category rule, or an identity-accuracy claim. It makes no network/model calls and does not modify the input.

```sh
python3 scripts/prototype_merchant_matching.py --self-test
python3 scripts/prototype_merchant_matching.py --demo
python3 scripts/prototype_merchant_matching.py --input data/categorization/samples.csv
python3 scripts/prototype_merchant_matching.py --input data/categorization/samples.csv \
  --db data/merchant-matching-poc/new-sample.sqlite
```

CSV input needs `Description` and `Country` (CA/JP); an optional `Location` column supplies row-specific location evidence. The matcher does not use country to force identity. Stdout contains aggregates, method counts, and analysis-only aggregates for the five requested families; it never prints input descriptions or row identifiers. Output DBs must be new paths, are exclusively created with mode 0600, and are verified after reopen. The in-memory default requires no output file. Keep scratch data under ignored `data/`.

## Matching evidence and limits

The POC applies Unicode compatibility/case/punctuation normalization and limited Latin accent folding (not removal of Japanese combining marks). It first reuses a normalized-description hit. Merchant cores then remove explicit numbered metadata (such as `#123` or `Store 123`), a terminal long reference-shaped ID (six or more digits, or an alphanumeric token of at least eight characters with at least two digits), generic transaction qualifiers, and a location suffix only when it exactly matches that row's supplied `Location`. Country/city words are not global stop words; for example, `Canada` remains part of a merchant core unless supported by row-specific location evidence.

Only canonical-core equality or restricted fuzzy evidence links descriptions; a shared alphabetic prefix is never sufficient. This includes exact one-word cores when the core has usable merchant evidence (generic-only cores and processor-marker-only descriptions stay provisional). Fuzzy linking is restricted to one insertion/deletion in one token, compared only with fixed canonical anchors and accepted only with the existing 0.90 similarity threshold and 0.06 best-candidate margin. A one-letter substitution is not fuzzy evidence. Ambiguous candidates stay provisional; aliases do not become anchors. Method scores describe matching evidence, not calibrated confidence or probability. Long-ID shapes can still be misleading; clusters need human confirmation.

`--self-test` checks 13 synthetic positive pairs (including representative variants for Tim Hortons, PRESTO, Staples, Shoppers, and Petro Canada) and 12 distinct pairs by comparing assigned merchant IDs, regardless of method name. Distinct cases include two three-token brands with a shared two-token prefix, short numeric identifiers (`Studio 123`/`Studio 1234` and `7-Eleven`/`17-Eleven`), different short numeric suffixes, and a Japanese dakuten contrast. Numeric sequences remaining in the canonical cores must agree exactly before fuzzy matching; explicitly extracted branch/reference metadata is removed first. A same-catalogue check verifies that bare PRESTO, joined and spaced autoload/autoreload forms, standalone reload, and a payment qualifier resolve to one identity, while “Auto Parts” is not stripped. It also checks one-word-core matching, ambiguity, and fixed-anchor behavior at 0.85, 0.90, and 0.95. `--demo` prints the fictional cases through the actual matcher, including false-merge guards. Fixtures demonstrate mechanisms only; Staples, Shoppers, and Petro Canada have one prepared row each and no real variant validation.

## Local sample comparison

On the same 556-row prepared sample, the prior POC produced 221 provisional groups from 224 raw distinct and 223 normalized distinct descriptions (333 normalized hits, 2 fuzzy matches, 221 new groups). The revised generic matcher produced 208 provisional groups (333 normalized hits, 15 canonical-core matches, 208 new groups; no fuzzy or ambiguous assignments) in about 0.27 seconds. These are unlabeled counts, not precision or recall.

Analysis-only family counts changed as follows:

| Family | Rows / raw distinct | Prior groups | Revised groups |
| --- | ---: | ---: | ---: |
| Tim Hortons | 3 / 3 | 3 | 2 |
| PRESTO | 14 / 14 | 14 | 1 |
| Staples | 1 / 1 | 1 | 1 |
| Shoppers | 1 / 1 | 1 | 1 |
| Petro Canada | 1 / 1 | 1 | 1 |

The two structurally marked Tim Hortons branch-number variants group together. The remaining row has two unmarked trailing words and no matching row-location suffix; treating those words as metadata would risk merging distinct merchants, so it remains separate rather than being forced into the cluster. The source hash was unchanged. These are unlabeled aggregates, not identity precision. The prepared labels are not consulted by the matcher.

Quick sensitivity check: forward and reverse row order both produced 208 groups with identical membership; thresholds 0.85, 0.90, and 0.95 each produced the same memberships and 208 groups in either order. This small unlabeled corpus check is not a general order-independence or calibration guarantee.
