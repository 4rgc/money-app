# Issue tracker: GitHub

Use GitHub Issues in `4rgc/money-app`. Use the GitHub connector when available, or authenticated `gh` with an explicit repository. Never write to the upstream skills repository.

OpenSpec files are the canonical product requirements; issues link to them rather than duplicate them. Do not automatically publish a second specification via to-spec.

PRs as a request surface: no.

## Wayfinding operations

Map: issue labeled `wayfinder:map`. Tickets: sub-issues with `wayfinder:grilling`, `wayfinder:research`, `wayfinder:prototype`, or `wayfinder:task`. Prefer native sub-issues and blocking dependencies; when unavailable through the current integration, use parent links and an explicit checklist on the map. Claim a ticket by assigning the driving developer before work. Record resolution in a comment, close the ticket, and add a named context pointer to the map. Never claim unresolved evaluation work is complete.

## Publishing

Create tickets only when requested as part of the current workflow. Use named links, not bare issue numbers. Default triage labels are documented separately; create missing labels when first used.
