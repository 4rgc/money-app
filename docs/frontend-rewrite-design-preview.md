# Frontend rewrite design preview

**Task 0.2 design approval received.** After selecting Review A and reviewing the requested revisions, the user approved the revised preview: “Yeah looks good.” This permits implementation of the approved design. It is not production implementation, parity, accessibility compliance or the final usability/cutover acceptance required by tasks 0.12–0.13.

## Current design feedback

The approved direction is **Review A (split desk)**, the Overview baseline, prominent proposed-category badges, explicit ledger transaction-type handling, combinable transaction filters, the four-step import workflow, direct single-operation rule edits with impact confirmation, and merchant identity evaluation under collapsed Developer tools. Graphs and insights are later work, not part of this implementation milestone. Variants B and C remain discarded comparison explorations, not production requirements.

The isolated static server is already running for review. Open `http://127.0.0.1:43116/?variant=A#categorization`. To start a new isolated preview when needed:

```sh
python3 -m http.server 43116 --bind 127.0.0.1 --directory web/frontend-rewrite-prototype
```

Use the floating bottom bar or left/right arrow keys to switch A/B/C. The URL’s `variant` parameter survives refresh. The other screens are available from the sidebar. The actual legacy hashes `#categorization`, `#transaction-review`, and `#merchant-review` route to Review, Transactions, and the collapsed Developer tools section. Earlier-draft aliases `#categorizationReview` and `#transaction-reviewtransactions` are also accepted, but are not legacy links.

## Review variants

- **A — Split desk (default):** compact selectable queue beside a persistent detail pane. Best fit for rapid item-by-item review and keeping identifying evidence visible alongside the list.
- **B — Table + detail panel:** broad, dense table first; selected-item detail sits in a separately framed panel below the table. Gives the queue more horizontal room and emphasizes scanning before inspection; it is not an overlay or closable drawer.
- **C — Queue + inline focus:** narrower centered queue with a focused detail section beneath it. Strongest sequential reading order and a straightforward narrow-screen adaptation, at the cost of more scrolling.

All six product destinations are represented: Overview, Review, Transactions, Imports, Rules, and Advanced merchant-label review. Advanced clearly separates identity review from category decisions and shows the missing-index state. Unimplemented budgets, savings, proration, reimbursement, recurring, and trend features are identified as unavailable, not presented as working controls.

## Screen and state coverage

- **Overview:** approved baseline, with regular/all and period controls, incomplete-report disclosure, and category sums that match the displayed total. No graphs are added. Any later graph/insight design remains outside this checkpoint.
- **Review A:** queue and detail are side-by-side on desktop and preserve queue-then-detail reading order when stacked. Proposed categories have an adjacent textual badge and remain proposals until explicit confirmation. Ledger review has a transaction-type choice; Transfer, Investment trade, and Contribution hide spending-category and learning controls and are described as excluded from spending. An unresolved type cannot be confirmed until resolved. Samples are category-only and hash-isolated; they cannot edit transaction type or create ledger rules. Category/type/learning/branch drafts are separate in-memory drafts keyed by record and reset on source switch. Bulk selection remains checkbox-only.
- **Transactions:** text search (merchant OR description) can combine with date range, absolute CAD amount bounds, category, type, account, and regularity filters. Active filters appear as removable chips; Clear all and empty-result recovery are available. Amount filters accept up to two decimal places and compare safe integer cents by magnitude; displayed transactions retain their signed CAD amount. The table includes type, category, regularity, account, and date. The editor’s “Use this decision again” choices are optional and mock-only; the source description is immutable.
- **Imports:** four navigable stages (Back/Continue): file/account → mapping → preview → final check. The file is seeded and fictional, never opened. Account/mapping changes invalidate the preview and reset row selection; Back/Continue preserves state otherwise. Preview includes selectable rows, a correctable invalid date, an unchecked possible overlap, and two distinct same-file purchases. Final check reports selected/skipped counts and the exact-file finalization warning; “Simulate import” is mock-only.
- **Rules:** direct rule inspection. Category, reuse scope, pause, and individual description removal are distinct single-operation workflows. Each edit leads to a plain-language “Review change” impact panel before its simulation confirmation. Pending, automatically derived, and protected manual counts are explicitly fictional. Technical revision details are collapsed. The rules are illustrative, and the UI does not apply any heuristic or backend operation.
- **Developer tools → Merchant identity evaluation:** explains this is an optional developer diagnostic for local merchant matching quality, not a budgeting or spending-categorization task. Shows the unavailable-index state, no preselected identity, known-name-not-gold and uncertainty paths, plus mock search/export.
- **Inspect state:** prototype-only toolbar covers ready, loading, empty, error, conflict, model offline, index missing, saving, success and uncertain write. Messages describe safe next steps; uncertain writes say not to retry automatically.

## Visual system and component direction

The standalone prototype uses system fonts, compact 14px body text, 11–12px metadata, 17px section headings and a 22px page title. Spacing tokens are 4/8/12/16/24/32px. Shared left edges, quiet surfaces, modest borders and space between groups establish hierarchy without a card-grid dashboard. The green accent marks active navigation and primary actions; semantic warning/error roles use text as well as color. CSS custom properties follow OS light/dark preference; there is no theme switch. The prototype bar is visibly separate from product chrome.

**UI Skills loaded and applied:** `jakubkrehel/better-layout` informed shared-edge alignment, queue-before-detail DOM/source order, whitespace grouping, full-text evidence, one primary action per view, progressive disclosure for extra transaction filters, and responsive layouts that collapse when the content no longer fits. `shadcn-ui/shadcn` informed the future production primitive mapping below; the hand-built prototype is not presented as shadcn. `jakubkrehel/better-accessibility` informed native labeled controls, non-nested row/checkbox interaction, skip-to-content, route-change heading focus, inline status/error semantics, explicit focus styling, reduced-motion handling, and checkbox label treatment.

**Production mapping (proposal, not installed or implemented here):** shadcn Sidebar/navigation for the application shell; Table for transaction and dense queue views; Card/semantic surface composition for focused content; Checkbox and Field/Select form controls; Alert for persistent recoverable states; Accordion/Collapsible for evidence; and Badge for textual status. A Sheet or Drawer would only fit if an overlay interaction is chosen; variant B currently has a persistent inline detail panel. Review and Rules should use these primitives composed in feature-owned React modules. The current HTML/CSS/module-JS preview is intentionally not the approved Vite/React/strict-TypeScript/shadcn/Tailwind production stack and must not be used to claim that stack is complete. Fetch the actual component documentation via the shadcn CLI before production implementation.

## Responsive behavior and semantics

At narrow widths, the sidebar becomes a horizontally scrollable task navigation and Developer tools remains a disclosure. A preserves queue-then-detail source order when its columns stack; B places the detail panel after its table; C remains sequential. Extra transaction filters are disclosed until requested. Long descriptions wrap or remain available in full, and wide tables scroll within their own container. Inputs have labels; checkboxes are not nested inside row buttons; navigation focus moves to the new heading; filter submission preserves the result focus target. Status colors have text cues, native controls are used, and reduced-motion disables transitions/animations.

## Quick review walkthrough

1. **Review:** open `#categorization`; select ready rows on page 1, move to page 2 and select another to inspect cross-page selection. Focus “TRANSFER REF 884102”, choose **Transfer**, and verify category/learning controls disappear and the confirmation describes exclusion from spending. Switch to **Prepared samples** to inspect category-only sample behavior. Toggle the branch checkbox, change selection, and verify its per-record draft remains.
2. **Transactions:** open `#transaction-review`; enter merchant/description text and a date range, expand additional filters, add an absolute CAD amount/category/type/account/regularity condition, and apply. Remove a filter chip or Clear all. Select an expense, inspect its reusable-rule choices, then choose Transfer and verify the spending category/rule controls are replaced by an explanatory note.
3. **Imports:** visit Imports and proceed through each stage. In Preview, correct row 5 to `2026-11-10`, validate, select/deselect the overlap, then continue to final check and use the explicitly simulated action. Back up to change a mapping and verify preview readiness is lost.
4. **Rules:** visit Rules, select a rule, click **Change** for just category or scope, choose one value, **Review change**, inspect the impact panel, then confirm or go back. Separately try **Pause rule** and **Remove from this rule**. No confirmation writes data.
5. **Developer tools:** expand the collapsed navigation item or open `#merchant-review` to see the purpose and missing-index explanation.

**Current-revision browser smoke check:** Chromium exercised a Review Transfer confirmation (category controls absent and non-spending result), combined transaction text/category filters and Clear all, all four import steps including mock validation, and a direct rule category edit through impact review. All six destinations loaded at 1440px/320px in light/dark modes (24 screen combinations), without page-level horizontal overflow, JavaScript errors, API requests or external requests. These are prototype mechanics checks, not production parity.

**Not yet verified:** screen-reader behavior; keyboard-only journeys/focus restoration; 200% zoom; contrast measurement; RTL; and a full accessibility audit. Design approval does not imply these checks passed or constitute final production usability acceptance.

## Prototype boundaries and limitations

All records and amounts are fictional and hard-coded. The directory is standalone and static: no API, fetch/XHR, file reading, local storage, persistence, model call, external asset, package, or financial backend interaction. Review decisions, rule corrections, import, transaction save, merchant search/export, and state controls are simulations only. Transaction filtering operates on six in-memory fictional rows; production must separately choose server-side filtering/pagination for larger histories. Rule impacts are illustrative counts, not computed results. Production must implement API validation, stale-response/race handling, drafts, and authoritative safeguards from OpenSpec. Parent should re-run browser checks against this revision before presenting it for the next user review.
