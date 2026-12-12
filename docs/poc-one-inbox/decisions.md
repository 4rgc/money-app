# One-inbox decisions

The current text of every decision from the wayfinder map [One-inbox POC against the real input paths](https://github.com/4rgc/money-app/issues/19). Each entry already folds in later revisions; the linked ticket holds the reasoning. Update this file whenever a map ticket resolves. The map is closed: these decisions are folded into the `build-budget-tracker` OpenSpec change, and [spec-trace.md](spec-trace.md) maps each one to its requirement. The POC code lives only on the `poc/one-inbox` branch.

Tags say where a decision lands: **inbox**, **overview**, **imports** (import screen and importer), **schema**, **matching**.

Terms follow [GLOSSARY.md](../../GLOSSARY.md): *incoming bank funds* is PayPal's record of money received from a card or bank; *outgoing bank charge* is the statement's record of the same money leaving.

## Coverage ([#22](https://github.com/4rgc/money-app/issues/22))

- **C1** [imports, schema] Each import declares the date range it covers for its account. The preview shows "This file covers <from> to <to>", prefilled from the first and last row dates, editable. Stored as date ranges per account, never months.
- **C2** [imports, schema] A declared range stays editable after commit. It is a derived review field, not raw evidence.
- **C3** [imports, schema] Imports that predate C1 get a range inferred from their first and last row dates, marked "inferred" on the Imports timeline, editable.
- **C4** [imports, schema] A **Close account** action records a stop date. After it the account counts toward no month's completeness. The real app has no such action today.
- **C5** [inbox] A PayPal purchase is **waiting** while some open account that could have paid it does not cover the 7 days on either side of its date. Once all do and nothing links, it is **no charge found**. A PayPal purchase after a close date that no imported account paid reads "paid from an account you don't import". An account **could have paid** only if it is open, kept in CAD, and has ever had an outgoing bank charge that mentions PayPal ([#30](https://github.com/4rgc/money-app/issues/30)). A card paying PayPal for the first time makes nothing wait; its charge still links when its statement arrives, because links are re-derived on every import.
- **C6** [overview] A month is **complete** when every open account covers all of it (from that account's first covered date to its close date, PayPal included) and nothing in it waits for an answer. A partly uncovered month is marked partial, naming the account and missing dates. The Imports timeline shows the same holes. Revised ([#30](https://github.com/4rgc/money-app/issues/30)): only questions that change totals keep a month from being complete (PayPal links, unreadable groups, "What was this money?", "What did it cost in CAD?"). Rows without a category count as Uncategorized and the month reads "Complete, 12 uncategorized". The status is one line per cause, e.g. "Partial: Birch card is missing Sep 1–14, chequing is missing Sep 26–30. 2 questions. 1 payment waiting for a file." The stretch after an account's last import, up to today or its close date, is a hole too.
- **C7** Dependencies run one way: the inbox reads coverage; the Overview reads coverage and the inbox.

## Import-time problems ([#23](https://github.com/4rgc/money-app/issues/23))

- **I1** [imports] A file the importer refuses (bad row, unsupported format, exact re-import) stays an error on the import screen and never reaches the inbox.
- **I2** [imports, matching] Duplicates are decided by coverage. Rows dated outside every earlier import's coverage for the account go in as they are. Inside the overlap, identical rows (same date, description, amount) are counted: copies already stored are skipped, surplus copies imported, stored rows the new file lacks kept. Leftovers are imported silently. The preview reports "Sep 25 to 30 overlaps your Sep import: 14 already there, 1 new." Replaces the per-row `possible_duplicate` flag for regular accounts. A wrong declared range cannot lose data. Only posted rows are counted; dropped pending rows never take part ([#30](https://github.com/4rgc/money-app/issues/30)).
- **I3** [imports] The preview has no row checkboxes. Unwanted rows are excluded later like any transaction. The omitted-rows bookkeeping goes.
- **I4** [imports, schema] Pending charges are dropped at import. The mapping gets an optional status column and posted value, prefilled "posted". Without a status column the preview asks "Any of these still pending?" over the file's last 7 days, nothing ticked by default.
- **I5** [imports] The prefilled coverage ends the day before the earliest dropped pending row.
- **I6** [inbox] Unreadable PayPal groups become inbox items; the import screen only links to them. Wording per problem kind: [#32](https://github.com/4rgc/money-app/issues/32).
- **I7** [inbox] Overlapping PayPal exports stay silent (the real app already merges them by counting); only a resulting unreadable group reaches the inbox.

## PayPal outgoing bank charges ([#24](https://github.com/4rgc/money-app/issues/24), revised by [#25](https://github.com/4rgc/money-app/issues/25))

- **P1** [matching] A statement row is a candidate outgoing bank charge when its description or details mention PayPal. Amount-only candidates are not used.
- **P2** [imports, schema] The mapping gets an optional **details** column: one secondary text column per format, stored with each row, shown under the description, searched by every description check (PayPal mention, rules). Bank layout: Sub-description. Chequing export: `payee` (with `transaction_sub_type` as description).
- **P3** [matching] A candidate that is the unique exact opposite of a purchase's incoming bank funds, within 7 days and nearest on both sides, links automatically once the purchase stops waiting (C5). A tie asks "Which charge paid for X?". Links are visible and undoable. Replaces accepting proposals on the reconciliation screen.
- **P4** [inbox] A PayPal-mentioning statement row with no match counts as spending under its own description, marked "waiting for a PayPal export", while PayPal coverage misses the 7 days around it. Once covered and still unmatched, the inbox asks "What was this PayPal charge?": "Added to my PayPal balance" (transfer) or "A purchase" (category).
- **P5** [inbox] When a purchase reaches "no charge found", its question also lists statement debits within 7 days whose amount exactly matches the incoming bank funds, even without a PayPal mention. Picking one links it. Applies whenever the incoming bank funds are in CAD. Revised ([#30](https://github.com/4rgc/money-app/issues/30)): a purchase in CAD that reaches "no charge found" also offers a PayPal-mentioning charge within 7 days and within 5% of it (a cross-border fee, for example), as one "Did this charge pay for X?" question. Never linked automatically; a charge already linked elsewhere is not offered; while the question is open the charge gets no question of its own (P4).

## Foreign charges ([#25](https://github.com/4rgc/money-app/issues/25))

- **F1** PayPal-converted purchases (conversion rows present) have actual CAD and match through P1 to P5. Nothing new.
- **F2** [inbox, overview] A card-converted purchase counts at an estimate, marked "about", until its charge links: the card's FX rule prediction when one exists, else the Bank of Canada rate alone. The CAD that finally counts is the linked charge. With several FX rules ([#30](https://github.com/4rgc/money-app/issues/30)): each card's near charges are checked against that card's rule; the "about" amount shown before the link uses the rule of the card that last paid this merchant, else the Bank of Canada rate alone.
- **F3** [matching] A card-converted purchase links automatically when it has stopped waiting (C5), exactly one PayPal-mentioning charge is within 3 days and within 3% of the estimate, and no other purchase claims that charge. Otherwise the inbox asks "Did this charge pay for X?" listing the near charges. An owner-entered FX rule tightens the estimate.
- **F4** FX rules are not learned from answers: cards convert at network rates that differ from Bank of Canada daily, so a derived fee does not predict the next charge. Finding: the real app's exact-prediction currency matching likely rarely fires for the same reason (unverified on real data).
- **F5** [matching] Card-converted refunds follow F2 and F3 against card credits. A refund is expected where its purchase was paid from ([#30](https://github.com/4rgc/money-app/issues/30)): a card-funded purchase is refunded to that card and matched only there; a balance-funded one goes back to the PayPal balance and nothing is matched.
- **F6** [matching] Every automatic link waits for C5, CAD matches included.
- **F7** [overview] Rows in accounts kept in a foreign currency count at that day's Bank of Canada rate, shown as "converted", with no question. Such rows become ordinary transactions that keep the original amount and currency ([#30](https://github.com/4rgc/money-app/issues/30)), so rules, categories, types and pairing apply. Schema change. Must be tested with PayPal foreign-currency purchases, both funded from the foreign-currency account and converted to CAD by PayPal, with no double counting.

## Transfers ([#26](https://github.com/4rgc/money-app/issues/26))

- **T1** [matching] A row typed by a rule or the owner as a transfer to an account the owner doesn't import, or as a contribution, is excluded from spending with no question. Card payments may be typed on both sides the same way.
- **T2** [matching] Untyped rows pair automatically: exactly opposite amounts, two of the owner's accounts, within 7 days, each the other's only candidate, both dates covered. A paired row is a transfer whatever its description. Typed rows are never re-decided by pairing; when one does pair, the pair stands. Pairs are visible and undoable. "Both dates covered" means the 7 days around each row are covered on the other account ([#30](https://github.com/4rgc/money-app/issues/30)).
- **T3** [inbox] The inbox asks nothing about transfers.
- Differences from the real app: it needs both rows marked before pairing, has no date window, and counts unpaired marked rows as spending.
- The owner kept T2 with some hesitation; revisit if the play-through shows it rarely fires or pairs wrongly.

## Categorization ([#31](https://github.com/4rgc/money-app/issues/31))

- **K1** [inbox] The inbox absorbs the categorization queue; the separate Review screen goes. Rules and rule inspection keep their own screen.
- **K2** [inbox] A backlog is one bulk item, "N merchants have suggested categories", opening a list-and-detail layout (list left, merchant right; on phones list, then full-screen detail with back). Accept all at once, fix the wrong ones. Merchants without a suggestion become single questions. Later imports bring new merchants as single questions. Revised ([#30](https://github.com/4rgc/money-app/issues/30)): no backlog marker. Whenever 3 or more merchants are waiting with a suggested category they share one bulk card, from any import; 1 or 2 are single questions.
- **K3** The local model runs automatically after every import; no manual job.
- **K4** [inbox] Category questions go to PayPal purchases on the PayPal account, never to PayPal-mentioning statement rows (P3, P4 cover them) or to rows already typed or paired.
- **K5** [inbox] Accepting can save a rule: "remember for future imports" is on per merchant by default, off for a merchant whose past rows carry different categories.
- **K6** [inbox] The suggestion includes the type, shown only when it isn't plain expense or income. Accepting a transfer or contribution type is how T1 rows get typed.
- **K7** [inbox] Category questions appear at once, except for **known transfer patterns** (a description that paired before, or one the owner marked "sometimes a transfer"): those wait until the 7 days around them are covered on the owner's other accounts, then get a category question only if unpaired.
- **K8** [inbox] Every inbox question carries what is needed to answer it in place: account, date, amount, description, details, and case evidence such as "no matching deposit in your other accounts between Sep 22 and Oct 6".
- **K9** [inbox] Questions are sorted by impact ([#29](https://github.com/4rgc/money-app/issues/29)): first by how many transactions one answer settles (its own rows, plus for a category or "What was this money?" question every other unanswered row with the same description that "remember" would cover), then by the CAD those rows add up to, then oldest first. Each card says it: "Settles 12 transactions, $340.00". "Later" still moves a question to the end.
- **K10** [inbox] After an answer the inbox opens the question that followed it in the list as shown, never one further down. Questions the answer creates take their sorted place, marked New. The list does not re-sort under the owner while they answer; it re-sorts on the next visit.

## Reimbursements ([#33](https://github.com/4rgc/money-app/issues/33))

- **R1** [inbox] Incoming money that is not paired as a transfer, not typed by a rule (payroll, for example) and not a merchant refund gets "What was this money?": **Someone paid me back** or **Income** (pick a category). This replaces the plain category question for such rows (K7).
- **R2** [inbox, matching] After "Someone paid me back", the question suggests up to three expenses from any account, dated from 60 days before to 4 days after the repayment (the expense may still be posting). Ranked by whether the repayment equals the expense's remaining cost or an even share of it (1/2 to 1/6) within $1 or 3%, whichever is wider, then by recency. A search covers the rest.
- **R3** [inbox] One repayment can cover one or many expenses. Several selected opens a split editor in the list-and-detail layout (K2): expenses with search and checkboxes on the left, selected ones with editable amounts and full, 1/2, 1/3 and 1/4 buttons on the right, and a running "Allocated $X of $Y, $Z left over (counts as income)". Amounts are prefilled in proportion to each expense's remaining cost, then adjusted. On phones: list, then the selected expenses. Revised ([#30](https://github.com/4rgc/money-app/issues/30)): the prefill shares out only what is left after typed amounts, across untouched rows; search results carry share labels too; an expense already fully paid back reads "Already paid back" and cannot be picked.
- **R4** [matching, overview] An allocation lowers that expense's cost. Several repayments to one expense add up to at most its cost. Any excess over the allocations counts as income without asking; the real app's remainder question goes. Reports attribute the repayment to the original expense's month (the glossary's actual view).
- **R5** [inbox] When the details name a person who paid the owner back before, "Someone paid me back" is pre-selected with matching expenses suggested. Nothing saves without a tap.
- **R6** [imports] Personal payments received through PayPal get the same question instead of becoming unreadable groups. Requirement on the PayPal parser, which today recognises only merchant payments. The owner doesn't expect this case.
- **R7** [inbox] "Income" in "What was this money?" offers "remember for future imports", on by default as in K5: later rows with the same description and details are typed as income in that category and never asked. Details are part of the key because e-transfer deposits share one description and differ only by payer. A new payroll source is asked once, and that is acceptable ([#29](https://github.com/4rgc/money-app/issues/29)).

## Unreadable PayPal groups ([#32](https://github.com/4rgc/money-app/issues/32))

- **U1** [inbox] Two kinds the real app marks unresolved are routed elsewhere: a tie created by funding reconciliation gets the P3 tie question; a foreign purchase or refund with no CAD (`missing_cad_evidence`) gets the F2 estimate and F3 or F5 matching. Only the rest count as unreadable.
- **U2** [inbox] Every unreadable group gets one question shape: "We couldn't read this PayPal activity", with its raw rows in plain words (date, type, name, amount and currency, status) and three answers: **It was a purchase** (confirm amount, pick a category; it counts), **No money moved, ignore it**, **Leave it for now**. The parser's reason sits behind a "Why can't the app read this?" line.
- **U3** [inbox] The likely answer is pre-selected, never saved without a tap. A merchant row present (fee arithmetic, funding mismatch, unlinked conversion, several merchants at once): "It was a purchase" with that row's amount and name, one line per merchant. No merchant row (authorization with nothing behind it, void that doesn't add up, ACH denial without its reversal): "No money moved". Revised ([#30](https://github.com/4rgc/money-app/issues/30)): a lone conversion row with no merchant row is a "No money moved" case, not a purchase case. When fee arithmetic fails, the prefilled amount is the total that left the account, not the merchant line.
- **U4** [overview] "Leave it for now" keeps the group's money out of totals and keeps its month from being complete (C6): "September has 1 unanswered PayPal item".
- **U5** [matching] A confirmed purchase then behaves like any PayPal purchase: its incoming bank funds row, if present, is matched by P1 to P5; a foreign amount counts at the F2 estimate until linked; with no funding row it is paid from the PayPal balance.
- Today the real app only lists unresolved groups with their reason and raw rows; their money is absent from totals until a parser update reads them.

## Play-through findings ([#30](https://github.com/4rgc/money-app/issues/30))

- **S1** [inbox] A PayPal-mentioning outgoing bank charge asks nothing while any PayPal purchase within 7 days of it is still waiting (C5).
- **S2** [inbox, schema] Default income categories: Salary, Interest, Gift, Other income, editable where expense categories are. "Income" in "What was this money?" picks from them (R1, R7).
- **S3** [inbox] "No charge found" is silent: the purchase counts at PayPal's CAD amount, paid from the balance or an account the owner doesn't import, and shows only in Payments.
- **S4** [imports] The PayPal parser recognises received personal payments and routes them to "What was this money?" (R6). Raw PayPal rows are read back from the stored import text (a multi-line field would break the row index).
- **S5** The bulk answer always sends explicit items; "no change" is not a separate answer.
- **S6** Open, each its own follow-up issue blocking the work it touches: answers when PayPal groups are reprocessed ([#36](https://github.com/4rgc/money-app/issues/36)); older manual decisions in the inbox ([#37](https://github.com/4rgc/money-app/issues/37)); undo against the real decision tables ([#38](https://github.com/4rgc/money-app/issues/38)). Trips and groups as inbox questions are a later improvement, not part of this change.
- **S7** These decisions are folded into the existing `build-budget-tracker` change, editing its requirements in place and adding inbox tasks; that change is merged afterwards. Any other new feature gets its own ticket ([#30](https://github.com/4rgc/money-app/issues/30)).
- **S8** [matching] A row the owner typed or protected by hand is never linked automatically. When it is the only candidate, the purchase gets "Which charge paid for X?" with that row listed.
- **S9** [matching] A row typed as a transfer, by a rule or the owner, is left out of spending with no question, whether or not it pairs and whatever account it names. Transactions marks an unpaired one "no matching row found". The old "unpaired stays spending until paired" rule applies only to untyped rows.
- **S10** [transactions] There is no separate Payments screen: the Transactions screen gets a PayPal purchases filter, a status per purchase (settled, waiting for a file, no charge found, about, converted) and a detail view with the link evidence.
- **S11** [inbox] The top-bar notifications pop-out goes; the Inbox link in the navigation carries the question count.
- **S12** [overview] Untyped incoming money counts as income provisionally until "What was this money?" is answered; its month stays partial meanwhile.
- **S13** Sample and fictional data never appear in the production app. They run as a separate instance with its own database files (staging versus production); the prepared-samples source goes from Review and the inbox.
- **S14** The inbox is the priority. Old UI and planned work the inbox replaces (the Review screen, the reconciliation page, the notifications pop-out, replaced tasks) are removed from the spec; checked tasks stay as history.
- **S15** [matching, inbox] Undoing an automatic match ("Not right, undo this match", in Handled for you and in the Transactions detail) is remembered: that link or pair is never made automatically again, and the purchase gets "Which charge paid for X?".
- **S16** [overview] Past rows confirmed as Transfer that never paired stop counting as spending; past months are recomputed and shown once in Handled for you ("6 past transfers no longer count as spending (−$1,240.00)") with a link to the rows in Transactions.
- **S17** Merchant-label evaluation stays, in the sample instance only; production does not show it.
- **S18** The `#review` route goes with no redirect; the Inbox replaces it.
- **S19** [inbox, transactions] There is no separate waiting list: "waiting for a file" is a status in Transactions, and the inbox shows "N waiting for a file" linking there. A waiting purchase counts at PayPal's CAD amount when PayPal shows one, else at the "about" estimate (F2).
- **S20** [inbox] Answer details proven in the POC stay in the spec: "Keep the estimate" pre-selected on "What did X cost in CAD?", and the answers of "What was this PayPal charge?".
- **S21** [inbox] The owner can undo any answer and the state before it returns (P3, T2 "visible and undoable"); how that maps onto the real decision tables is [#38](https://github.com/4rgc/money-app/issues/38).
- **S22** [matching, inbox] Undoing an automatic transfer pair returns both rows to ordinary rows: the outgoing one counts as spending and gets a category question, the incoming one gets "What was this money?". If they were a transfer after all, the owner types one of them and it is settled by its type (S9).
- **S23** [schema, matching] (#38, decided by arena on the owner's behalf, [ADR 0020](../adr/0020-answer-journal.md)) Answers go in an append-only journal under the existing operation receipts and are projected into the existing decision tables in the same transaction; readers do not change. Undo recomputes a row's owner-writable fields from its pre-inbox baseline plus the answers still in force, refuses only when those fields were changed outside the inbox, and suspends later answers that no longer fit instead of refusing. Allocations and recurring links are re-projected around a review change.
- **S24** [matching] One refresh runs funding matching, transfer pairing and currency matching after every import, answer, undo and reprocess; all three skip rejected pairs and rows the owner protected or typed by hand, which closes today's gap where funding matching ignores manual overrides.
- **S25** [inbox] (#37) Older owner decisions are not copied anywhere: a row with a manual override, typed transfer or contribution, type rule, allocation, recurring charge, manual link or live confirmed rule counts as answered. It cannot be undone from the inbox, but an answer given over it can be undone back to it. Stored automatic currency matches and pairs stay until the new matching rules replace them (disclosed once, as S16), and each can be undone singly, reversing what it changed on the bank row.
- **S26** [imports, inbox] (#36) Reprocessing stays explicit and previewed. Answers key to transaction ids and PayPal group ids, never event keys. A purchase whose event key changes is rebound to its existing transaction when the group has exactly one earlier event of the same kind and amount (fixing today's duplicate merchant transaction); groups with an unreadable-group answer are skipped; answers that no longer fit are suspended and their questions reopen. The preview lists rebinds and reopened questions first.

## Spec gaps approved by the owner (2026-12-12)

The agent filled these in while writing the specs; a provenance audit found no decision behind them, and the owner approved them as written.

- **S27** [matching] Every percentage limit is compared on integer cents without rounding, boundary included: |difference| × 100 ≤ percent × expected. This covers the 3% card limit (F3), the 5% near-charge offer (P5) and the repayment limit (R2), where the 3% is taken of each expense's share.
- **S28** [matching] "Within 3 days" (F3) means within 72 hours, inclusive, when both records carry usable timezone-aware timestamps, and otherwise within 3 source calendar days, inclusive, with date-only precision disclosed and no time invented.
- **S29** [matching, overview] Foreign-currency gaps (F2, F7):
  - When a row's daily Bank of Canada rate is missing, its CAD value is unavailable and disclosed, never guessed.
  - When the rate a card-converted estimate needs is missing, the estimate is unavailable and the inbox asks "What did X cost in CAD?".
  - A PayPal purchase paid from an account kept in that currency counts at that day's Bank of Canada rate, marked "converted", with no question.
  - A USD purchase paid from a USD account counts once, at the converted amount of the account row.

## Facts the decisions rest on

- Sample runs ([#20](https://github.com/4rgc/money-app/issues/20), [#21](https://github.com/4rgc/money-app/issues/21)): both bank files and PayPal import; the card export is refused (date format); the chequing export needs a non-merchant description. Nothing is typed at import, so funding matching has no candidates until classification. The samples exercise almost none of the hard PayPal cases.
- Fixtures ([#28](https://github.com/4rgc/money-app/issues/28)): fictional files in `money/poc/fixtures/` import cleanly and exercise every case and every PayPal problem kind. Coverage, pending, overlap counting, the details column, tolerance matching and untyped pairing exist only in the POC overlay. Funding reconciliation can mark a group unresolved after import (a tie), not only the parser.

## Open

[#29](https://github.com/4rgc/money-app/issues/29) play-through and [#30](https://github.com/4rgc/money-app/issues/30) spec changes. Not yet specified: reprocessing after an interpreter change, older manual decisions in the inbox, undo against the real decision tables, trips and groups.
