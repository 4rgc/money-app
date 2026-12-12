# 0021: Agent approvals are a check from main, and owner-only paths need the owner as code owner

Status: accepted
Date: 2026-12-12

## Decision

Supersedes [0015](0015-agent-merge-gates.md); its gates stay, but the two approvals are enforced differently. Agents may merge low- and medium-risk PRs. Medium means a two-way door that can't corrupt stored data; anything that writes stored data is high risk and the owner merges it. An agent merge needs all of:

- The `gates` check from `.github/workflows/pr-gates.yml`: at most 400 changed lines (lockfiles excluded); agent PRs don't touch owner-only paths (`.github/`, hooks, agent instructions and skills in every agent tool's folder, `scripts/`, dependency files, `.gitignore`, configs and dev tooling that run code), add network, subprocess or dynamic-code use, or come back after a review agent requested changes. The network check is a regex tripwire; deliberate obfuscation is the security agent's job.
- The `approvals` check from `.github/workflows/agent-review.yml`: the review agent and the security agent, each a separate GitHub App, both approved the PR's current head commit. A later push needs fresh approvals, and neither app is the implement agent app that pushes. The check runs on every pull request event and fails rather than skips for forks and drafts, because GitHub counts a skipped required check as passing. Main requires this check with zero required approvals, because GitHub counts no App review toward required approvals.
- The owner's review, as code owner (`.github/CODEOWNERS`, "Require review from Code Owners" on main), on any PR that touches an owner-only path. A PR can fake a required check only with workflow code that isn't on main, so that code is in its own diff and the owner sees it.
- `test` passing. Required checks accept results only from GitHub Actions.

Gate and review workflows run on `pull_request_target`, so they always come from `main` and a PR can't change them. They never check out or run the PR's code: they read it as git refs. An Actions event policy allows `pull_request_target` for these workflow files only. Agents push with an app token that has no Workflows permission.

Issue text is untrusted wherever it comes from. Any account with triage access, agents included, may set an issue's priority; the label means triaged, not trusted.

## Why

The repo is public, so anyone can put text in front of the weekly agents, and a hijacked agent has a shell. Limiting who may label issues only moves that trust to whichever agent can label. Bounding what any agent can merge holds however it was steered: the paths that run on the owner's machine, send data out or change the gates stay with the owner, and everything else needs two independent reviewers to approve on the first try. Under 0015 the two app approvals never counted toward branch protection, so no agent PR could merge at all; a check computed from main restores the intended rule, and code-owner review on the owner-only paths keeps a PR from replacing that check.

## Revisit if

A gate blocks routine agent work often enough that the owner merges it by hand anyway, a reviewer is shown to approve harmful changes, a new tool folder or runnable config appears outside the owner-only list, or GitHub adds native per-app required reviewers or path restrictions for public repositories.

## Source

PRs [#14](https://github.com/4rgc/money-app/pull/14), [#16](https://github.com/4rgc/money-app/pull/16) and [#104](https://github.com/4rgc/money-app/pull/104); [docs/agents/risk-tiers.md](../agents/risk-tiers.md).
