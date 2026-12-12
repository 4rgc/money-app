# 0015: Agent merges pass hard gates and two reviewers

Status: accepted
Date: 2026-12-07

## Decision

Agents may merge low- and medium-risk PRs. Medium means a two-way door that can't corrupt stored data; anything that writes stored data is high risk and the owner merges it. An agent merge needs all of:

- The `gates` check from `.github/workflows/pr-gates.yml`: at most 400 changed lines (lockfiles excluded); agent PRs don't touch owner-only paths (`.github/`, hooks, agent instructions, `scripts/`, dependency files, `.gitignore`, configs that run code), add network, subprocess or dynamic-code use, or come back after a review agent requested changes. The network check is a regex tripwire; deliberate obfuscation is the security agent's job.
- Two approvals, from the review agent and the security agent, each a separate GitHub App. GitHub doesn't count App reviews toward branch protection's required approvals, so the `approvals` job in `.github/workflows/agent-review.yml` enforces this instead: both must approve the current head commit, so a later push needs fresh approvals, and neither is the implement agent app that pushes. Main requires that check with zero required approvals, and requires the owner's review, as code owner, on any PR touching an owner-only path, so no PR can merge workflow code that fakes a check without the owner (amended 2026-12-12).
- `test` passing. Required checks accept results only from GitHub Actions.

Gate and review workflows run on `pull_request_target`, so they always come from `main` and a PR can't change them. They never check out or run the PR's code: they read it as git refs. An Actions event policy allows `pull_request_target` for these workflow files only. Agents push with an app token that has no Workflows permission.

Issue text is untrusted wherever it comes from. Any account with triage access, agents included, may set an issue's priority; the label means triaged, not trusted.

## Why

The repo is public, so anyone can put text in front of the weekly agents, and a hijacked agent has a shell. Limiting who may label issues only moves that trust to whichever agent can label. Bounding what any agent can merge holds however it was steered: the paths that run on the owner's machine, send data out or change the gates stay with the owner, and everything else needs two independent reviewers to approve on the first try.

## Revisit if

A gate blocks routine agent work often enough that the owner merges it by hand anyway, a reviewer is shown to approve harmful changes, or GitHub adds native per-app required reviewers or path restrictions for public repositories.

## Source

PRs [#14](https://github.com/4rgc/money-app/pull/14) and [#16](https://github.com/4rgc/money-app/pull/16); [docs/agents/risk-tiers.md](../agents/risk-tiers.md).
