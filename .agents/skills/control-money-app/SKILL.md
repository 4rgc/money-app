---
name: control-money-app
description: Run the money app on fictional data and prove a change works before merge. Use for every check of the running app, and for the Testing section of a PR.
---

# Control the money app

Use `node scripts/control.mjs` (or `npm run control --`) for every check of the running app. It runs a separate server on `.scratch/control/fictional.sqlite`, which is gitignored. Never point it, or any test, at `data/` or the owner's live database ([ADR 0001](../../../docs/adr/0001-local-only.md), [ADR 0013](../../../docs/adr/0013-versioned-migrations.md)).

```sh
node scripts/control.mjs doctor                      # runtimes, deps, hooks; prints the fix for each failure
node scripts/control.mjs dev --fresh --seed          # new fictional workspace with examples/sample.csv imported
node scripts/control.mjs request GET /api/transactions --contains Loblaws
node scripts/control.mjs request POST /api/backups --data '{}' --contains token
node scripts/control.mjs execute --code-file frontend/tests/support/seed_legacy_paypal.py
node scripts/control.mjs browse --path '#review' --record   # screenshot and video in .scratch/control/
node scripts/control.mjs map '#overview'             # seed-and-reach notes for one screen
node scripts/control.mjs health                      # the dev server runs the current commit
node scripts/control.mjs stop
```

`dev` reuses a healthy server; after changing Python code, run `dev --fresh` so `health` matches. `dev` serves `frontend/dist` when it exists, so rebuild with `npm --prefix frontend run build` before browsing a frontend change. `execute` runs a Python fixture with the dev database path as its only argument; write new fixtures with fictional values only.

Categorization calls the owner's local model at `127.0.0.1:9292` when it is running; otherwise groups wait in review. There is no preview deployment: the app is local-only, so local proof is the whole proof.

## Proof

Before marking a PR ready:

1. Add or update the test that covers the change and run `npm run verify`.
2. `doctor`, then `dev --fresh --seed`.
3. Prove the behaviour with `request ... --contains <text>` or `execute --code-file <fixture>`.
4. For UI changes, `browse --path <hash> --record` and look at the screenshot.
5. If you added a screen or API route, update [docs/feature-map.md](../../../docs/feature-map.md); `map --check` fails until you do.

Cite the exact commands and results under **Testing** in the PR, and say what you could not verify.
