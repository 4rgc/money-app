# Sample export coverage of the one-inbox edge cases

Question: GitHub issue 4rgc/money-app#21. Which of the POC edge cases (A to N in `docs/poc-one-inbox/grounding.md`) and which real PayPal lifecycles (`interpret_group` in `money/paypal.py`) do the owner's sample exports exercise? Do the bank and card samples overlap the PayPal sample enough to exercise funding matches, transfers and foreign-currency matching? Which cases need fictional fixtures?

The sample exports are private and are not in git. This note holds only counts, month-level ranges and yes/no answers. Counts come from running the repo's own `money.paypal.parse` on the PayPal export and from a read-only script over the other files (the script is not committed).

## Inputs

| File | Format | Rows | Months covered |
|---|---|---|---|
| the PayPal export | PayPal activity export, 15 headers, `%d/%m/%Y` dates | 61 rows in 27 timestamp groups | four months |
| bank file 1 | Bank export: Filter, Date, Description, Sub-description, Status, Type of Transaction, Amount. Debits positive, credits negative | 154 (134 debit, 20 credit) | overlaps the PayPal window |
| bank file 2 | Same 7-column layout | 402 (all debit) | overlaps the PayPal window |
| the card file | Card export, header row plus 3 data rows, 4 columns | 3 | inside the PayPal window |
| the chequing file | Chequing activity export, 12 columns | 6 (5 credits, 1 debit) | inside the PayPal window |

Every statement file has rows inside the PayPal window (plus or minus 7 days).

## Edge cases A to N

"Count" is the number of sample records that exercise the case. "PayPal side" means the PayPal export half of a case only; "bank side" means the statement half.

| Case | Exercised by samples? (count) | Fixture needed? |
|---|---|---|
| A. Clean auto-match, CAD purchase with one exact charge | No (0). 15 CAD purchase groups and 19 settlement-eligible funding events exist, but 0 have a bank or card row with the exact CAD amount within 7 days | Yes |
| B. Category known by a rule | Not a property of an export; it depends on owner rules. Not determinable from the samples | Yes, with a rule seeded in the fixture |
| C. Foreign purchase, CAD known via PayPal conversion | PayPal side only (4 groups: 3 USD, 1 JPY, all `actual_cad`). Bank side: 0 matching charges | Yes, for the bank side |
| D. Tie between two exact charges at equal distance | No (0). 4 funding amounts repeat inside the PayPal sample, but no bank row matches any funding amount within 7 days | Yes |
| E. Foreign purchase with no CAD amount in PayPal | No (0). All 4 foreign purchases carry conversion rows, so none is `missing_cad` | Yes |
| F. Foreign refund, CAD arrives with a later card statement | Partial. PayPal side: 1 JPY refund group, resolved with CAD from conversion rows. The later card credit: 0 | Yes, for the card credit |
| G. PayPal funding with no matching charge, nearby charge of different amount | Ambiguous. All 20 CAD funding events are unmatched, but the samples cannot show whether the covering statements are complete, and no nearby different-amount charge was found. Not a clean instance | Yes |
| H. Bank charge not imported yet (statement ends before it) | No (0) | Yes |
| I. Bank PAYPAL charge with no PayPal record | Bank side yes (1). One row in bank file 1 mentions PayPal, dated well before the PayPal export starts. The "resolved by importing an older export" half is 0 | Partly: needs an older PayPal export paired with such a bank row |
| J. Bank PAYPAL charge that is a balance top-up | No (0). No bank PayPal row falls inside PayPal coverage | Yes |
| K. Owner categorized before PayPal details, now conflicts with a rule | No (0). Owner state, not export content | Yes |
| L. PayPal rows the parser cannot interpret | No (0). All 27 groups resolve; there are 0 unresolved groups. The sample does contain voided authorizations and a denied ACH withdrawal, but they pair up and resolve as bookkeeping | Yes |
| M. Bank charge after PayPal coverage ends | No (0). The only PayPal-described bank row is outside coverage on the early side. Bank statements end in the same month PayPal ends | Yes |
| N. Ordinary bank items: card payment transfer, income, unknown merchants | Partly. Ordinary debits (536 in the two 7-column files, plus 1 in the chequing file and 3 in the card file) and credits (20 in bank file 1, 5 in the chequing file) exist, so income and uncategorized items are exercised. Card-payment transfer pairs: 0 (see overlap) | Yes, for the transfer pair |

## PayPal lifecycle kinds seen in `interpret_group`

All 27 timestamp groups resolve. Every unresolved kind (`unsupported_lifecycle`, `conflicting_relationships`, `missing_cad_evidence`) has a count of 0.

| Kind | Status | Count |
|---|---|---|
| purchase with funding, CAD | resolved | 15 |
| purchase with funding, foreign, CAD from conversion rows | resolved | 4 (3 USD, 1 JPY) |
| refund with funding, foreign JPY (funding is a withdrawal, not settlement-eligible) | resolved | 1 |
| bookkeeping: general authorization (pending) | resolved | 3 |
| bookkeeping: voided authorization lifecycle (void plus Other) | resolved | 3 |
| bookkeeping: denied ACH withdrawal reversal | resolved | 1 |
| purchase with authorization and funding combined | resolved | 0 |
| foreign purchase with no conversion (`missing_cad`) | resolved with `valuation_status=missing_cad` | 0 |
| fee or total arithmetic unsupported | unresolved | 0 |
| multiple funding, multiple merchant events, purchase and refund together | unresolved (`conflicting_relationships`) | 0 |
| orphan or duplicate conversion, funding amount mismatch | unresolved | 0 |
| foreign purchase with conflicting or missing CAD conversion | unresolved | 0 |
| authorization void without a matching Other row, authorization conflicting with purchase | unresolved | 0 |
| unsupported type or status, unaccounted row | unresolved | 0 |

Funding events: 20 in total (12 card deposits, 7 Pending bank deposits, 1 withdrawal). 19 are settlement-eligible. All 20 are in CAD. The 7 Pending bank deposits become eligible only when the amount exactly mirrors the purchase, which the sample exercises on the PayPal side.

Correction to the POC grounding: case L there treats an authorization placed then voided as uninterpretable. The real parser resolves a void that has a unique matching Other row and a unique prior pending authorization, and the sample contains 3 such groups. An unresolved L needs a fixture where a companion row is missing.

## Overlap between bank, card and PayPal samples

- Date overlap: yes, every statement file has rows inside the PayPal window.
- Funding matches (exact opposite CAD cents within 7 days, `_reconcile_paypal_funding_locked`): no. Of 20 CAD funding events, 0 have a bank or card row of equal amount within 7 days in any of the four statement files. Equal amounts exist at some other date for 4 events in bank file 1 and 1 in bank file 2, all outside the 7-day window, so they are coincidences. The reconciler also considers only rows flagged `paypal_transfer_intent`, which the bank PayPal detector sets from a literal "paypal" in the description. The only such row predates PayPal coverage, so even an exact amount match would have no eligible candidate. Result: 0 matches, 0 ties, 0 near-misses.
- Transfers: no. Across all file pairs, 0 rows have an exact opposite amount within 7 days (a debit in one file against a credit in another). One equal-amount pair exists between bank file 1 and bank file 2, but both are debits, so it is not a transfer pair.
- Foreign-currency matching: no. The 4 foreign purchases and 1 foreign refund get CAD from PayPal conversion rows, so no estimate-versus-charge matching is needed, and no bank or card row lies near them. The estimate path (cases E and F) has 0 inputs.
- The exports do not say which account type they belong to. Account typing (regular, card) comes from import setup.

## Fixtures needed

Each fixture is fictional (invented merchants, amounts, dates) and uses the real export format named, so the import adapters are exercised and not bypassed.

1. Cases A, D, G, M: a PayPal activity CSV in the 15-header layout (card deposit and Pending bank deposit rows plus purchase rows), plus bank CSVs in the 7-column layout (debits positive) with PAYPAL-described charges: one exact match, one equal-distance pair split across a bank-layout file and an card-file-style card file, one near-amount charge, and one dated after PayPal coverage ends.
2. Case C bank side and case E: a PayPal CSV with USD and JPY purchases, one with General Currency Conversion rows (CAD known) and one without (`missing_cad`), plus a card CSV charge near but not equal to the reference-rate estimate.
3. Case F: a PayPal CSV with a foreign Payment Refund, plus a later card CSV with a credit (negative amount in the 7-column layout) smaller in CAD than the purchase.
4. Case H: a card CSV whose last date precedes a PayPal funding date, plus a second card CSV for the next period holding the charge.
5. Case I resolution: a bank CSV with PAYPAL charges before a PayPal CSV starts, plus an older PayPal CSV covering them.
6. Case J: a bank PAYPAL charge inside PayPal coverage, with a PayPal-balance purchase in the PayPal CSV and no funding row for it.
7. Case L: a PayPal CSV with a General Authorization (Pending) whose Void of Authorization has no matching Other row, and a fee-bearing row, to produce unresolved groups of kind `unsupported_lifecycle` and `conflicting_relationships`.
8. Case N transfer: a bank CSV debit labelled as a card payment and a card CSV credit of the same cents within 7 days.
9. Cases B and K: seeded owner state (a rule, then an earlier manual categorization), not an export format; use the existing scenario seeding.
