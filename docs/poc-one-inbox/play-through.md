# POC v2 play-through

Answers [#29](https://github.com/4rgc/money-app/issues/29): when the samples and fixtures are played through POC v2, which assumptions hold, which break, and which inbox questions appear, disappear or change. The decisions are in [decisions.md](decisions.md), added by PR #41 (the link is dead until it merges). This page is throwaway-POC evidence, not a spec. The POC code (`money/poc`, `frontend/src/poc`, its tests and fixtures) lives only on the `poc/one-inbox` branch.

## What v2 is

v2 reads a real scratch ledger read-only and adds an overlay the real app cannot store.

- Engine: `money/poc/v2_engine.py` (pure `derive`), loader `v2_load.py`, overlay helpers `overlay.py`, workspace `v2_store.py`. The default fictional mode (`engine.py`, `store.py`) is unchanged.
- Evidence from the ledger: statement rows, `paypal_groups`, `paypal_native_events`, `paypal_events`, funding and currency matches, transfer pairs, type rules, category rules, FX rules, Bank of Canada rates, and the raw import text in `imports.source`.
- Overlay from the manifest: declared coverage per import, close dates per account, details column, status column and pending marks, marked transfer patterns, stand-in model suggestions.
- Raw text is re-read per `transactions.source_row` for the details column, the status column and the raw PayPal rows (through `paypal_group_evidence`).
- Where the engine's own result and the stored result differ, `findings` in the state lists it (`ppish`, `pair_not_stored`, `link_not_stored`, `stored_link_not_made`, `link_differs_from_stored`).

## Run it

Fixtures (fictional):

```bash
python3 -m money.poc.build_fixture_db --out .scratch/poc-v2/fixtures-PROTOTYPE.sqlite
python3 -m money.poc --real-db .scratch/poc-v2/fixtures-PROTOTYPE.sqlite --manifest money/poc/fixtures/manifest.json
# add --web-root frontend/dist to serve the page; http://127.0.0.1:8790
```

Samples: build the scratch ledger with the owner's own script, write a manifest outside the repo (one entry per import with `import_id`, `account`, optional `details_column`, `status_column`, `pending_values`; top-level `accounts` with `kind`), and pass both paths to the same command. With no `declared_coverage` every range is inferred from row dates and marked "inferred". Never commit the ledger or the manifest.

Tests: `python3 -m unittest tests.test_poc_engine tests.test_poc_http tests.test_poc_v2`. `tests/test_poc_v2.py` builds the fixture ledger into a temp dir with the real importer and has at least one test per decision id.

## API

Same server, same idempotent writes (`answer_id`, `op_id`). Everything is JSON; money is integer cents; dates are `YYYY-MM-DD`.

### `GET /api/poc/state?month=YYYY-MM`

Top level: `revision, month, months, month_status, counts, questions, categories, income_categories, waiting, handled, payments, totals, coverage, imports, answers, findings, dropped_pending, last_import`.

- `counts`: `{questions, waiting, handled, by_kind: {kind: n}, payments_by_status: {status: n}}`.
- `month_status[]` (C6, one per month in `months`): `{month, complete, reasons: [{kind, text, ...}]}`. Reason kinds: `coverage` (`account`, `missing: [{from, to}]`), `paypal_unanswered` (`count`, `question_keys`; U4 wording), `questions` (`count`, `question_keys`), `waiting` (`count`). Show `text` verbatim.
- `coverage[]` (Imports timeline): `{id, name, kind, currency, close_date, first, ranges: [{from, to}], holes: [{from, to}]}`. `imports[]`: `{id, label, account, imported, covers: {from, to} | null, inferred, rows, pending_dropped}`.
- `totals` (for `month`): `{month, spent_cents, income_cents, reimbursed_cents, estimated[], converted[], categories[], left_out[]}`. `estimated` rows are the "about" amounts; `converted` rows are F7.
- `payments[]`: `{id, date, month, merchant, kind (spending|refund|income|transfer|contribution|topup|repayment|ignored), counts, cad_cents, cad_state (known|entered|estimate|converted), foreign, category, category_source, status, paid_by, note, question_key, evidence[], reimbursed_cents, account}`. `status`: `settled`, `waiting`, `no_charge_found`, `question`, `deferred`, `left_out`.
- `handled[]` (automatic links and pairs): `{key, payment_id, text, reject: {kind, subject}}`. To undo, POST `reject` to `/api/poc/answers/direct` with `value: {}`.
- `findings[]`: engine versus stored interpretation, for the play-through only.

### Question card (K8)

Every card has `key, kind, title, context, facts[], evidence_line, evidence[], options[], amount_cents, date, month, months[], deferred`.

- `context`: `{row_id, account, date, description, details, amount, amount_cents, currency, cad_cents, converted}`. Render these five fields on every card.
- `evidence_line`: one sentence of case evidence, for example "No matching withdrawal in your other accounts between Oct 13 and Oct 27."
- `options[]`: `{id, label, effect, likely, input}`. `likely: true` means pre-selected, never saved without a tap. `input` (when present) names what the client must send: `{fields: [...], ...}`.
- `deferred: true` (U4) means answered "Leave it for now"; the card stays, sorted last.
- `months[]` lists every month the question blocks (a category question blocks all months holding its payments).

Kinds, in inbox order: `unreadable`, `tie`, `which`, `near`, `cad`, `charge`, `money`, `repay`, `bulk`, `category`.

| kind | key | extra fields | options |
|---|---|---|---|
| `unreadable` (U2 to U5) | `unreadable:<group>` | `raw[]: {date, type, name, amount, currency, status, text}`, `why`, `problem`, `prefill_lines[]: {name, currency, cents, category}` | `purchase` (input `lines`), `nothing`, `leave` |
| `tie` (P3) | `tie:<pp>` | | `link:<row>` per charge, `outside` |
| `which` (P5) | `which:<pp>` | | `link:<row>` per debit, `none`, `outside` |
| `near` (F3, F5) | `near:<pp>` | `estimated`; evidence notes carry the percent off | `link:<row>`, `reject` |
| `cad` (F2) | `cad:<pp>` | | `keep`, `enter` (input `cents`) |
| `charge` (P4) | `charge:<row>` | | `topup` (debits only), `purchase` (input `merchant`, `category`) |
| `money` (R1, R5, R6) | `money:<row>` | `remembered_payer`, `suggested[]` when the payer paid back before | `repayment` (`likely` for a remembered payer), `income` (input `category` from `income_categories`) |
| `repay` (R2, R3) | `repay:<row>` | `candidates[]`, `editor: {repayment_cents}` | `allocate` (input `allocations`) |
| `bulk` (K2) | `bulk:categories` | `items[]`, `categories[]` | `accept_all` (input `items`) |
| `category` (K2, K5) | `category:<merchant key>` | `merchant_key`, `remember_default` | one option per category; input `remember` |

`repay.candidates[]`: `{expense, merchant, date, account, cost_cents, remaining_cents, share (2..6, 1 = whole cost, null), suggested (top three), presets: {full, "1/2", "1/3", "1/4"}}`, ordered share matches first, then newest.

`bulk.items[]`: `{merchant_key, merchant, suggested, source, kind (null unless transfer or contribution, K6), payments, total_cents, remember_default, remember_note, rows[] (contexts)}`. `source` is `your rule`, `your past rows` or `stand-in for the local model`.

### Writes

- `POST /api/poc/answers` `{answer_id, question_key, option_id, input?}`. Inputs:
  - `unreadable` / `purchase`: `{lines: [{name, cents, currency, category}]}` (cents in the line's currency; a foreign line counts at the F2 estimate).
  - `cad` / `enter`: `{cents}`. `charge` / `purchase`: `{merchant, category}`. `money` / `income`: `{category}`.
  - `repay` / `allocate`: `{allocations: [{expense, cents}]}`. Rejected with 400 when one allocation exceeds that expense's remaining cost or the total exceeds the repayment. The excess becomes income without asking.
  - `bulk` / `accept_all`: omit `input` to accept every suggestion as shown, or send `{items: [{merchant_key, category, remember, type?}]}` with the corrected rows. `remember: true` saves a merchant rule; `false` saves one answer per payment.
  - `category:<key>` options: `{remember: bool}`, default from `remember_default`.
- `POST /api/poc/answers/direct` `{answer_id, kind, subject, value}` for kinds `link, outside, reject, topup, describe, cad, unreadable, category, type, money, allocate` (see `v2_engine.SHAPES`).
- `POST /api/poc/answers/undo` `{op_id, answer_id}`; `POST /api/poc/imports/add|remove` `{op_id, import_id}` (re-derives coverage); `POST /api/poc/reset`.
- Replies: `{ok, duplicate, effect, opened[], closed[], state}`; stale question: 409 `question_changed`.

### Split editor helpers (R3)

- `GET /api/poc/split?row=<repayment row>&expenses=<id,id,...>` returns `{allocations: [{expense, cents, remaining_cents}], allocated_cents, left_over_cents, repayment_cents}`: amounts prefilled in proportion to each expense's remaining cost (largest remainder rounding, capped at the remaining cost). The client shows "Allocated $X of $Y, $Z left over (counts as income)" from these numbers and recomputes locally as the owner edits.
- `GET /api/poc/expenses?q=text` searches counted expenses of any date (the "search covers the rest").

## Decision by decision (fixtures)

Fixture ledger: 15 imports from 15 fictional files. Case names refer to `fixtures/manifest.json` `decisions` text.

| id | result | evidence |
|---|---|---|
| C1 | holds | Declared range per file from the manifest; Imports timeline `coverage[].ranges` and holes (Maple Bank Chequing Oct 15 to 31). |
| C2 | holds | Range is overlay data; changing it re-derives waiting and months (test edits a range). Real app stores only per-month omitted counts. |
| C3 | holds | With no manifest every range is inferred from row dates and marked `inferred`. |
| C4 | changed | Close date works (Birch, Elm, Visa leave later months). Needs the owner to close accounts; a quiet card otherwise holds everything (finding 1). |
| C5 | holds, with gaps | Hollow Bundle waits on Birch Quiet Card; links once Birch covers; Harbour Books (Nov 8) reads "paid from an account you don't import". "Could have paid" and held rows are underspecified (findings 1, 2, 3). |
| C6 | holds | Oct names the missing accounts and dates; Aug turns complete after its questions are answered. Category questions block months (finding 9). |
| C7 | holds | Coverage derives from imports only; answers never change it. |
| I1 | holds | 3 refused entries create no import and no question. |
| I2 | changed | Counting works (3 Cafe Oak rows on Sep 26: 2 stored, 1 surplus). It must ignore dropped pending rows (finding 6). |
| I3 | holds | Every non-pending row is stored; nothing reads omitted-row counts. |
| I4 | holds | 9 pending rows dropped (Status column and status-less marks). |
| I5 | holds | Visa prefill ends Sep 17, the day before its earliest pending row. |
| I6 | holds | 7 unreadable groups become inbox cards; the raw rows come from `imports.source` through `paypal_group_evidence` (finding 12). |
| I7 | holds | `paypal_unresolved.csv` overlaps `paypal_main.csv`; no duplicate purchase or question. |
| P1 | holds | Twinleaf links through a Sub-description mention; amount-only candidates are not auto-linked. Stored flag misses 3 mentions (`ppish` findings). |
| P2 | holds | Details stored per row for Sub-description and `payee`. |
| P3 | holds | Auto-links gated by C5; Hazel Goods tie asked; links undoable. Stored links missed 3 (card-converted, details-only) and linked 1 earlier than C5 allows. |
| P4 | holds, changed | Waiting for a PayPal export (Lakemarket) then "What was this PayPal charge?" with top-up or purchase. A row that is a candidate of a waiting purchase must also wait (finding 3). |
| P5 | holds | Quill Stationery lists the POS debit with no PayPal mention; picking it links. |
| F1 | holds | Converted purchases carry CAD and match normally. |
| F2 | holds, changed | FX rule estimate 83.63 versus Bank of Canada alone 81.59; marked about while unlinked. Rule choice before the card is known (finding 8). |
| F3 | holds | One near charge links (Starbound, Tideway); two near charges ask (Northgate). |
| F4 | holds | No answer kind learns an FX rule. |
| F5 | holds | Tideway refund links the Oct 1 credit once Birch is covered; waits until then. Whether a refund goes to a card or the balance has no evidence in some groups (finding 11). |
| F6 | holds | Every automatic link, including exact CAD, waits for C5. |
| F7 | changed | Foreign account rows convert at the day rate with no question, but the real app stores them only in `currency_sources`, with no transaction row to hold a rule, category or type (finding 10). |
| T1 | holds | TFSA contribution, card payment and typed transfers leave spending silently. |
| T2 | holds | Untyped Oct 15 and 16 pair; stored typed pairs stand; duplicates or uncovered windows block a pair. Fires once untyped in the fixtures, 0 times in the samples (finding 7). |
| T3 | holds | No question touches a paired or typed transfer row. |
| K1 | holds | Categorization questions live in the inbox. |
| K2 | holds, underspecified | One bulk card plus singles for merchants without a suggestion. "Later imports bring singles" needs a rule (finding 4). |
| K3 | not testable | No local model here; a manifest stand-in and rules are named in every suggestion `source`. |
| K4 | holds | No category question for PayPal-mentioning statement rows; PayPal purchases are asked. |
| K5 | holds | Remember default true; false for Oak Street Corner Cafe (mixed past rows); false saves per-payment answers. |
| K6 | holds | `kind: transfer` shows on the Interac merchant; accepting types the rows and excludes them. |
| K7 | holds | A marked or previously paired pattern waits for the other accounts' 7 days, then asks. |
| K8 | holds | Context and evidence line on every card (test checks all). |
| R1 | holds, changed | Payroll typed by rule, pairs and merchant refunds are not asked. Every other incoming row is (finding 5). |
| R2 | holds | 100.01 shared three ways suggests the dinner at share 3; Oct 9 repayment suggests the theatre posted Oct 11; repayment on another account finds the card expenses. |
| R3 | holds | 195.00 over 240, 90 and 60 prefills 120, 45 and 30; presets full, 1/2, 1/3, 1/4. |
| R4 | holds | Allocation lowers the expense's cost in its own month; over-allocation is refused; excess counts as income. |
| R5 | holds | After Sam paid back once, the second Sam deposit pre-selects "Someone paid me back" and suggests the pizza. |
| R6 | holds, needs parser | The importer leaves the PayPal personal payment unreadable today; v2 routes it from the raw rows to the same money question (finding 13). |
| U1 | holds | Hazel tie, Starbound and Tideway refund (missing CAD) are not unreadable; 7 groups are. |
| U2 | holds | One shape, plain raw rows, reason behind `why`. |
| U3 | holds, one mismatch | Fee Mart, Double Fund, Short Fund pre-select purchase; Pine Rentals nothing. The "unlinked conversion" fixture has no merchant row (finding 14). |
| U4 | holds | "Leave it for now" keeps the card, zero in totals, and the month reads "September has N unanswered PayPal items." |
| U5 | holds | A confirmed Fee Mart counts and is paid from the PayPal balance; a confirmed USD line counts at the estimate. |

## Samples (aggregate only)

v2 over the owner's samples ledger (two bank files, a chequing file and a PayPal export; the card export is refused, as before). Counts only; nothing from the files appears here.

- Evidence: 562 statement rows (all bank accounts), 20 PayPal purchases or refunds, 4 imports, 0 pending rows dropped, every coverage range inferred.
- Inbox: 247 questions: 223 `category` singles, 22 `money`, 1 `charge`, 1 `bulk` (4 merchants; the suggestions came from hints already in the POC scenario). No ties, near charges, unreadable groups or transfer questions.
- PayPal purchases by state: 10 no charge found, 10 waiting. 20 of 20 are funded from a bank or card. Only 1 statement row mentions PayPal (found through the details column, not the description), so nothing links.
- Payments (spending and refund) by status: 539 settled, 10 waiting, 10 no charge found, 1 question.
- Transfers: 0 pairs, 0 typed rows of 562.
- Incoming rows: 25, of which 22 are asked "What was this money?".
- Months: 25 listed, 0 complete. 22 are partial only because questions are unanswered; 3 are partial for coverage or waiting. After answering all 240 questions with default answers, 22 of 25 months are complete and the 3 left are coverage or waiting.
- Stored versus engine: 1 `ppish` finding, nothing else (the samples hold no stored links, pairs or rules).

## Findings for the spec

1. **One quiet account stalls every link (C5, C4).** A card with no activity but a stale range keeps every purchase within 7 days of its end waiting. Fixtures: Hollow Bundle waits on Birch. Close account fixes it, but nothing prompts the owner. Decide: a "no activity here" declaration, or only count accounts that ever held a PayPal-mentioning row.
2. **"Could have paid" is underspecified (C5).** v2 uses every open non-PayPal CAD account, clips to each account's first covered date and close date, ignores accounts with no import, and excludes foreign-currency accounts. In the samples this leaves 10 of 20 purchases waiting because inferred ranges differ between accounts.
3. **Candidate rows of a waiting purchase must wait too (P4).** Without it the Tideway credit and the Hollow Bundle charge are asked "What was this PayPal charge?" while their purchase is still waiting. v2 holds them.
4. **Backlog versus later imports is stateless in v2 (K2).** The spec says later imports bring single questions but keeps no state. v2 shows one bulk card when 3 or more merchants have suggestions. A real build needs a "first import batch" marker or a threshold.
5. **R1 asks for every incoming row.** In the samples 22 of 25 incoming rows are asked, and each new payroll account asks again. "Income" needs a remember-as-rule step like K5, and income categories do not exist (v2 invents Salary, Gift, Interest, Other income).
6. **I2 counting must ignore dropped pending rows.** The builder first counted stored pending rows against the posted copies and lost two posted rows. Count posted rows only.
7. **T2 fired once untyped in the fixtures and never in the samples.** No wrong pair appeared. It also needs the other account's window covered, which the spec says only as "both dates covered": v2 requires the 7 days around each row on the other account.
8. **F2 rule choice before the link.** FX rules belong to an account, but the paying account is unknown before the link. v2 uses the first enabled rule that applies on the date. Fine with one rule; wrong with several.
9. **Category questions block month completeness (C6, C7).** With "nothing waits for an answer" a two-year backlog keeps every month partial (22 of 25 sample months). Suggest that only questions that change totals block completeness (matching, money, unreadable), and categories show as a separate count.
10. **Foreign-currency account rows have no transaction row.** The real app keeps them in `currency_sources` only, so rules, categories, types and pairing cannot attach. v2 reads them from there and from raw text; F7 needs a schema decision.
11. **Refund destination (F5).** A refund is expected on a card when its group has funding evidence; a `missing_cad_evidence` refund has none, so v2 assumes the original purchase's source. The Kyoto refund (to the balance, no funding rows) is correctly not matched. Decide how a refund's destination is known.
12. **Raw PayPal rows are recoverable.** `paypal_group_evidence` plus `imports.source` give the raw rows; the earlier POC's "raw rows are not stored" gap is wrong for plain CSV imports. A multi-line field would break the row index.
13. **R6 needs the parser.** Today the PayPal importer marks a received personal payment `unsupported_lifecycle`. v2 reads the raw rows (a named, positive, non-refund row and no merchant row) to route it to the money question.
14. **U3 text versus fixture.** The decision lists "unlinked conversion" among the merchant-row cases, but the fixture group is a lone conversion row with no merchant, so "No money moved" is pre-selected. Either the fixture or the sentence is wrong. Also, for fee arithmetic v2 prefills the total that left (21.00), not the merchant row amount (20.00).
15. **Near-but-not-equal CAD charges split into two items (P3, F3).** Birchleaf (PayPal 9.99, card 10.34, 3.5% apart) is "no charge found" and the card row becomes a separate "What was this PayPal charge?". The old POC asked one near question. F3's tolerance applies to card-converted purchases only; consider a P5 line that offers near CAD charges.
16. **No-charge-found stays silent.** With no P5 candidate nothing is asked; the purchase counts from PayPal's amount ("no charge found" status only). Confirm that is intended.
17. **Stored interpretation differs in four ways on the fixtures:** 3 rows mention PayPal the stored flag misses, 3 links the real app cannot make (card-converted, details-only), 1 link it makes that C5 would still hold, 1 untyped pair it never stores. Reprocessing after an interpreter change is still not specified.

## Owner walk (round 2)

The owner played v2 on a phone and found the list-and-detail layout and the repayment split intuitive. Their feedback became K9, K10 and R7 in `decisions.md`, and the second round built them:

- **K10:** the inbox jumped down after an answer. The next question was picked by its index in a list that also held answered rows, and any question the answer created took focus. Now the question that followed opens in place, the order holds for the visit, and new questions are marked New without taking focus.
- **K9:** each question carries `impact: {rows, cad_cents}`. Questions sort by rows, then CAD, then oldest. On the fixtures the bulk card leads (27 rows), then two-row merchants and repeated e-transfers.
- **R7:** "Income" remembers by description plus details, so finding 5 is settled for payroll. A new payroll source is asked once.
- The `cad` question now has a fictional fixture (Pinegate Tools, USD 12.50). "Keep the estimate" never closed the question; that is fixed.
- Undo was tested for every answer kind and restores the derived state exactly.
- Keyboard-only use of bulk and split works. Two shortcuts were added: a merchant goes straight to its category select, and "Go to amounts" opens the split amounts.
- The split editor keeps typed amounts when the selection changes.

18. **Split prefill ignores typed amounts (R3).** Untouched rows are prefilled in proportion to the whole repayment, not to what is left after the typed rows, so the "left over" line is wrong when typed and prefilled rows are mixed.

## API findings (first UI walk)

- **A1.** `coverage[].holes` leaves out the stretch after an account's last range (for example Nov 16 to 30). Only `month_status` reasons carry it, so the Imports timeline shows a bare end of track.
- **A2.** `bulk` cannot send "no change", and `type` only means something when an item has a `kind`. The client always sends explicit items.
- **A3.** A `money` answer returns the `repay` key in `opened[]`. The client used it to focus the repay card; K10 now keeps focus on the next question and marks `repay` New.
- **A4.** Expense search results have no `share` or `suggested` fields, so hits that are not candidates show no share label.
- **A5.** The split prefill overwrote typed amounts. Fixed in round 2; finding 18 is what remains.
- **A6.** A repayment line has no "already fully paid back" signal beyond `remaining_cents`.
- **A7.** Unreadable groups with no merchant row have `amount_cents` 0 and show "no amount" (see finding 14).
- **A8.** Month status text has grammar slips ("1 payment in November wait for statements or exports").
- **A9.** One month can have five reason lines (one per account, plus questions and waiting). A grouped coverage reason would read better.
- **A10.** "Likely answer" with a pre-selected option worked. On `money` it appears only with a remembered payer, as intended.
- **A11.** At load the fixtures had no `cad` question (fixed in round 2), and `repay` appears only after a `money` answer.
