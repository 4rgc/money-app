---
name: ship-pr
description: Take a pull request to merged or parked. Use when a PR's code is written and it needs CI, review and merge.
---

# Ship PR

Risk tiers and who may merge are in [docs/agents/risk-tiers.md](../../../docs/agents/risk-tiers.md); the machine-readable policy is `.github/ship-pr.json`.

1. Fill the PR template, including Door, Risk and the System recap.
2. Prove the change with the [control-money-app](../control-money-app/SKILL.md) skill and cite the commands under Testing.
3. Run `npx kcd-skills@latest autopilot ship-pr <pr-number> --risk <tier> --json` and do the one action it returns: fix CI, answer review threads (fix, or reply with why), resolve conflicts, mark ready, merge or wait. Never skip or weaken a test to get green; when a PR changes a test expectation, the PR body says why.
4. Repeat step 3 until it says `merge`, `parked` or `done`. Add `--merge` only for a low- or medium-risk PR with green CI. High risk parks for the owner. Once a review agent has requested changes, the PR is the owner's: answer the threads if useful, then park it instead of pushing fixes for another review. Keep PRs to 400 changed lines or fewer, lockfiles excluded, and leave owner-only paths (listed under PR gates in risk-tiers.md) to the owner.
5. File leftover friction (search open issues first) and `Cleanup:` issues with a priority label, plus `needs-decision` when the owner must choose. See [docs/agents/triage-labels.md](../../../docs/agents/triage-labels.md).
6. Reply with what shipped, its risk, links, and what is left.
