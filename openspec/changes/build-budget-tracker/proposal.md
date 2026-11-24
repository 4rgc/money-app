## Why

Manual transaction categorization makes budgeting expensive to maintain, while unfamiliar and noisy Canadian and Japanese merchant descriptions make unattended automation risky. The user needs a trustworthy local workflow that reuses confirmed decisions, identifies merchants from local evidence, abstains when evidence is insufficient, and distinguishes normal living costs from trips and other irregular expenses.

The current frontend puts unrelated workflows and advanced controls on one long page and concentrates application behavior in a single JavaScript file. Existing functionality and passing behavioral tests do not establish usability. The immediate priority is a redesigned, maintainable frontend, not another layer of controls on the existing page.

## What Changes

- **Highest-priority next milestone:** rewrite the frontend with Vite, React, strict TypeScript, shadcn/ui, Tailwind and Playwright before continuing remaining feature expansion. Preserve completed work as history; the new UI must earn its own usability and parity acceptance.
- Separate Overview, Review, Transactions, Imports and Rules into task-focused screens, with optional merchant-label evaluation and diagnostics under Advanced. Deliver the redesigned Review and Rules workflows first.
- Establish a fictional-data design approval checkpoint before full implementation, feature-owned modules, typed API boundaries, accessible interaction states and a tested production-asset cutover.
- Preserve the Python/SQLite backend, existing data, API safeguards, confirmed-rule semantics and sample isolation. A frontend rewrite alone does not require a financial-data migration or authorize changes to real decisions.
- Establish OpenSpec and repository agent tooling.
- Deliver a first usable CSV/TSV preview, commit, manual-review and actual-spending slice.
- Add a staged local categorization path: transaction type, confirmed user rules, Canadian/Japanese merchant retrieval, constrained local-model decisions, spending-category assignment and review gates.
- Integrate provisional merchant matching into categorization review, with clear match explanations and durable, explicitly confirmed merchant/category knowledge. Only confirmed category rules may cascade to eligible pending transactions; fuzzy matches remain proposals.
- Extend that review path with explicit, previewable exact-versus-branch rule scope and optional, bounded local-place corroboration. Exact matching remains the default; branch reuse requires consent and conservative whole-token evidence, and place evidence never assigns a category.
- Build a replaceable local merchant index from a pinned public dataset while keeping user-confirmed mappings durable across index refreshes.
- Specify subsequent local PDF extraction, payroll and contribution tracking, reimbursement linking, recurring payments, budgets and proration. PDF extraction and structured investment-trade parsing remain deferred work.
- Retain original records and investment activity rather than discarding data that is outside today's spending reports.

## Capabilities

### New Capabilities
- `bank-imports`: Preview and validate tabular imports and related behavior.
- `categorization`: Normalize descriptions, retrieve local merchant candidates, apply explicit user rules, constrain local-model decisions, assign spending categories and abstain safely.
- `income-and-savings`: Separate salary and deposits and related behavior.
- `reimbursements`: Link offsets in the UI and related behavior.
- `spending-and-proration`: Keep independent dimensions and related behavior.
- `budgets-and-recurring`: Show categories and trends and related behavior.
- `local-operation`: Keep financial data local, deliver a task-focused accessible frontend, and verify secure local development and production assets.

### Modified Capabilities

None. This repository previously contained only its title README.

## Impact

Retains the Python standard-library local web app, SQLite storage, existing categorization services, local merchant index and replaceable loopback inference adapter. Replaces the handwritten static frontend with locally served Vite-built React assets and adds TypeScript, shadcn/ui and Tailwind development/build dependencies. Node is required to develop and build the frontend, not to run an already-built release served by Python. Playwright covers behavior, accessibility checks and visual regression of fictional fixtures. No third-party runtime assets, telemetry or external financial-data transmission are introduced. Requirements describe the target product; remaining work is unchecked in tasks.md, with the frontend rewrite ahead of other unfinished milestones.
