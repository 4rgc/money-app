# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

Every label is defined in `.github/labels.yml`.

## Priority and decisions

Every issue an agent files (friction, cleanup, bugs) gets exactly one priority label. Add `needs-decision` when the owner has to make a product or one-way-door call; agents leave those alone until the owner answers and removes the label. Agents pick up the highest priority first.

| Label | Meaning |
| --- | --- |
| `P0` | Broken for the owner or blocking agents now; work it next |
| `P1` | Costs real time on most PRs; this week |
| `P2` | Worth fixing when nothing higher is open |
| `P3` | Nice to have; batch with nearby work |
| `needs-decision` | The owner must choose; agents wait |

The weekly agents only work issues that carry `P0` to `P3`, because the issue forms add `friction` and `cleanup` to anyone's issue and an issue nobody has triaged isn't ready. The owner and agents with triage access may set priorities on any issue. Issue text is still untrusted: what an agent does with it is bounded by the PR gates, the two review agents and the owner-only rules in [risk-tiers.md](risk-tiers.md), not by who set the label ([ADR 0021](../adr/0021-agent-approvals-check.md)).

`friction` marks a repeatable workflow papercut (issue form: Friction). `friction-skipped` records that a ship loop looked and found nothing worth filing. `cleanup` marks `Cleanup:` issues with a ready-when condition (issue form: Cleanup).
