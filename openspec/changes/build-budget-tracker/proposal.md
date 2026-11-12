## Why

Manual transaction categorization makes budgeting expensive to maintain. The user needs a trustworthy local workflow that distinguishes normal living costs from trips and other irregular expenses while retaining an honest picture of total annual commitments.

## What Changes

- Establish OpenSpec and repository agent tooling.
- Deliver a first usable CSV/TSV preview, commit, manual-review and actual-spending slice.
- Specify subsequent local PDF extraction, decision-model categorization, payroll and contribution tracking, reimbursement linking, recurring payments, budgets and proration.
- Retain original records and investment activity rather than discarding data that is outside today's spending reports.

## Capabilities

### New Capabilities
- `bank-imports`: Preview and validate tabular imports and related behavior.
- `categorization`: Apply explicit merchant rules and related behavior.
- `income-and-savings`: Separate salary and deposits and related behavior.
- `reimbursements`: Link offsets in the UI and related behavior.
- `spending-and-proration`: Keep independent dimensions and related behavior.
- `budgets-and-recurring`: Show categories and trends and related behavior.
- `local-operation`: Keep financial data local and related behavior.

### Modified Capabilities

None. This repository previously contained only its title README.

## Impact

Adds a Python standard-library local web app, SQLite storage, static UI, tests, pinned OpenSpec development dependency, and vendored agent workflows. No bank credentials, remote deployment, external AI calls or real bank data are included. Requirements describe the target product; the implementation is only the first slice, with remaining work unchecked in tasks.md.
