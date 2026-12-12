# 0020: Owner answers are journalled and projected into the existing decision tables

Status: accepted
Date: 2026-12-11

## Decision

Completes the open part of [0016](0016-derived-inbox.md) (issues [#36](https://github.com/4rgc/money-app/issues/36), [#37](https://github.com/4rgc/money-app/issues/37), [#38](https://github.com/4rgc/money-app/issues/38)).

- **Journal.** Every inbox answer is a row in an append-only journal: kind, a subject keyed by stable references (transaction ids, PayPal group ids; never a PayPal event key), its value, the rows it touches, and the operation receipt it was written under ([0010](0010-revision-checked-writes.md), through the existing planning receipts). An undo is its own receipted row that names the answer it undoes. Triggers forbid updating or deleting journal rows. The effective answer for a subject is its newest answer not undone.
- **Projection.** In the same transaction, the answer is written into the tables every reader already uses (transactions, classification decisions, reimbursement sets and allocations, rules, manual PayPal links, PayPal native events), through the existing writers. Reports, Transactions and planning read nothing new.
- **Baseline and undo.** The first time an answer touches a row, the owner-writable fields of that row are saved once as its baseline. Undo recomputes those fields from the baseline plus the answers still in force and writes them back, so undo is exact and always available ([0016](0016-derived-inbox.md): undoing any answer returns the state before it). If those fields were changed outside the inbox, undo refuses with a conflict instead of overwriting; derived columns such as revision counters are not compared. A later answer that no longer fits after an undo is suspended, not deleted or refused: it is not projected and its question reopens showing the old answer, and it returns if the evidence does. Projection treats allocations and recurring charges as dependents of the rows they point at: to change a protected row's review fields it removes the dependent rows, writes the fields, then writes the dependents back from their effective answers in the same transaction, so the existing guard that blocks review edits on allocated rows stays in force everywhere else.
- **Rejections and derived matches.** "Not right, undo this match" is a rejection answer. Funding matches, transfer pairing and currency matching all skip rejected pairs and every row the owner protected or typed by hand, and run from one refresh after every import, answer, undo and reprocess. Automatic matches are a rebuildable cache, never read as decisions.
- **Existing data.** Nothing is copied. A row already carrying an owner decision (manual override, typed transfer or contribution, type rule, allocation, recurring charge, manual link, live confirmed rule) counts as answered and is never asked again; it cannot be undone from the inbox, but an answer given over it can, back to it. Automatic currency matches and pairs already stored stay until the new matching rules replace them; each can be undone singly, which also reverses what the match changed on the bank row and removes the transaction it created when nothing else refers to it. The rebuild under new matching rules is disclosed once in Handled for you, as past transfers are.
- **Reprocessing.** It stays an explicit, previewed owner action. A purchase whose interpretation key changes is rebound to its existing transaction when the group has exactly one earlier event of the same kind and amount; a group with an unreadable-group answer is skipped; an answer that no longer fits is suspended and its question reopens. The preview lists every rebind and reopened question first.

## Why

Every reader takes owner state from the stored tables, so a journal that writes through them gives exact undo, uniform receipts and remembered rejections without rewriting reports, and each step lands as a small PR with totals unchanged. A stored automatic currency match also changed the bank row and could create a transaction, so deleting stored matches in one migration would rewrite the ledger; keeping them until the matcher changes, with per-match undo, avoids that. Copying older decisions into a journal would invent a history that was never recorded.

## Revisit if

Projection and the stored tables drift despite the projection check, or an answer kind appears that the existing tables cannot hold. Then move readers onto a derived view of the journal one at a time.

## Source

Arena on the write path, decided on the owner's behalf (2026-12-11): base from candidate 3 (journal plus projection with baselines), with the single refresh and the funding-match protection gap from candidate 2, and suspension of no-longer-fitting answers from candidate 1. Decisions S23 to S26 in [the one-inbox decisions](../poc-one-inbox/decisions.md). Resolves [#36](https://github.com/4rgc/money-app/issues/36), [#37](https://github.com/4rgc/money-app/issues/37) and [#38](https://github.com/4rgc/money-app/issues/38).
