# Categorized bank PayPal reconciliation

## Scope and boundaries

Section 7 of `build-budget-tracker` covers the newly approved missing interaction:
an existing bank Expense/category decision plus a corresponding imported PayPal
purchase. Earlier section-6 automation is historical, not evidence for this page.
Requirements remain in OpenSpec; this file records implementation and verification.

At the automated delivery gate no private database or preview was changed.
The user subsequently authorized a backed-up real-data preview activation,
recorded below. No commit, push, merge or default cutover. Working schema remains
13; this feature uses existing decision/rule/receipt persistence, not a migration.

## Separately authorized preview activation

### Inspection visibility follow-up (verified and deployed)

Manual use exposed an inspection handoff bug: selecting a bank charge rendered
the correction after the bounded inventory without moving focus or scrolling to
it. Earlier Playwright clicks on subsequent controls scrolled automatically and
did not prove that inspection itself became visible to a person.

A new populated 23-row regression failed with viewport ratio zero. The first
focus/scroll fix passed 246 browser journeys and was separately approved for a
frontend-only deployment with a fresh schema-13 backup. Backend bytes, all stored
records and actual/prorated contributions were unchanged.

Further light/dark and zoom stress checks exposed list resizing after the initial
scroll, which could move the correction offscreen again on narrow layouts. That
first fix was not reliable across all layouts and has now been replaced. The
hardened handoff also reveals the correction after the inventory's layout update;
it passes 18
repeated pointer/keyboard/phone/zoom/theme cases, including repeated inspection,
unchanged fictional records and a visible keyboard heading outline. The complete
246-browser suite also passes against the hardened frozen assets:
`/tmp/opencode/money-reconciliation-inspect-stable-browser.log`.
Stress evidence: `/tmp/opencode/money-reconciliation-inspect-repeat-focus.log`.
Backend 466 Python/nine JavaScript, 212 frontend units, lint/typecheck/build,
syntax, strict OpenSpec and whitespace checks pass.

After a separate explicit approval the hardened UI was deployed to the identified
preview. Current release:
`/home/argc/.local/share/money-app/releases/20261126T182800.012012Z-paypal-inspect-stable-ui`.
Fresh recovery backup:
`/home/argc/.local/share/money-app/backups/20261126T182800.012012Z-paypal-inspect-stable-ui/pre-ui-fix-schema13.sqlite`.
Backend files are byte-identical to the prior release. Schema stays 13, and exact
comparisons preserve all current stored records and actual/prorated contributions.
Served assets and backup checksum were verified; the previous workspace identity
is rejected. Refresh the page before using the corrected Inspect handoff.

Historical first UI-fix release:
`/home/argc/.local/share/money-app/releases/20261126T181744.051595Z-paypal-inspect-ui-fix`.
Its fresh backup is
`/home/argc/.local/share/money-app/backups/20261126T181744.051595Z-paypal-inspect-ui-fix/pre-ui-fix-schema13.sqlite`.
This operation did not migrate, reprocess or reconcile financial data.

### Initial reconciliation-release activation

On 2026-11-26 the user requested “backup and do real data.” Only the identified
preview at **http://127.0.0.1:43119** was upgraded, using the verified frozen
release and a private recovery backup. Schema 11→13 was first proved on a staging
copy, then repeated against a fresh backup after the verified prior owner exited.

All pre-existing table columns and rows were compared exactly. Integrity, foreign
keys, regular/all summaries and the full actual/prorated contribution projections
were unchanged after migration and startup. Served assets matched the verified
release hashes; the reconciliation API received only a read-only smoke probe.
No private import, retained-evidence reprocessing or reconciliation was performed.
Workspace identity was rotated, and a read using the old identity was rejected.
Refresh existing tabs before manual validation.

Frozen release:
`/home/argc/.local/share/money-app/releases/20261126T172605.409484Z-paypal-reconciliation`.
Recovery directory:
`/home/argc/.local/share/money-app/backups/20261126T172605.409484Z-paypal-reconciliation-upgrade`.
Its `pre-upgrade-schema11.sqlite` checksum remains verified and its permissions are
0600 in a 0700 directory. Detailed comparisons remain private, outside git.
The prior release and deployment metadata are retained for owner-safe recovery;
asset rollback alone cannot reverse a database migration.

A final verifier initially requested `/index.html` (intentionally not served);
the correct `/` route passed without replaying migration or restarting again.
Default cutover, other private deployments and final usability acceptance remain
separately gated.

## Behavior and recovery

`money/paypal_reconciliation.py` owns inventory, previews and atomic correction.
Inventory includes negative regular-account Expense rows with literal PayPal text
or accepted PayPal intent, excluding already matched bank rows. The hypothetical
candidate pool includes all such rows, not just the selected bank, and all eligible
funding events. Exact opposite CAD, different account types, inclusive seven-day
distance and mutually unique closest choices apply. This page supports one
established purchase/funding pair; refunds, unresolved lifecycle/CAD evidence,
ties, existing matched counterparts, Transfer links and allocation/recurrence
memberships remain separate work.

Preview copies the ledger into memory. It changes nothing in the original.
Confirmation binds the selected bank, manual inclusion, learning choice,
workspace, policy and financial/rule/proposal baseline. It preserves raw imports,
dates, amounts and occurrence IDs, records protected explicit decisions and checks
that no other funding relationship changes. The bank retains category metadata;
the merchant inherits the bank's confirmed category/regularity/group. A protected
merchant with equal values retains its existing provenance unchanged; conflicting
protected merchant values block correction.

Future learning is separately unchecked consent. It saves exact account/context/
outflow-scoped bank type and exact account/PayPal-institution merchant category
knowledge. Broad rules and unrelated history are not rewritten. Always-review
or conflicting type/category authority prevents learning. One-off correction
creates no rule. New descriptions and unsupported evidence are not promised
automatic reconciliation; regularity/group are not learned.

Local HTTP routes:

- `GET /api/paypal/reconciliation`: bounded inventory (`offset`, `limit` 1–100,
  optional membership `snapshot_id`); changed pages conflict.
- `POST /api/paypal/reconciliation/preview`: only `bank_id`, `include_manual`,
  `remember`; in-memory effect preview or a workspace/selection-bound, explained
  read-only blocker. A blocked preview never supplies a confirmation token.
- `POST /api/paypal/reconciliation`: those same choices plus preview token,
  operation ID and explicit `confirm: true`.
- `GET /api/paypal/reconciliation/operations?operation_id=...`: exact durable
  receipt/verified absence plus the current workspace identity. A restored
  workspace cannot acknowledge an old request using a copied receipt.

Existing Host/Origin/JSON/workspace safeguards apply. Unknown replies retain the
global ledger-write lock in app-lifetime memory across navigation. Recovery checks
the exact payload hash and full previewed result, never equal category or pair
state alone. Verified absence clears the preview and requires a fresh inventory/
preview/confirmation. No automatic write replay or persistent browser storage.
Receipts survive service restart; browser reload does not preserve drafts.

## Final automated verification

**Section-7 automated delivery gate PASS.** Final release assets passed the full
production-browser suite. This is not private activation, final user acceptance
or completion of the remaining source/ingestion qualification.

| Check | Evidence |
| --- | --- |
| Focused service/HTTP | 19 passed in `/tmp/opencode/money-paypal-reconciliation-services.log` |
| Complete backend | 466 Python and nine JavaScript passed in `/tmp/opencode/money-paypal-reconciliation-release-backend.log` |
| Frontend contracts/session state | 212 passed in `/tmp/opencode/money-paypal-reconciliation-units.log` |
| Frontend lint/typecheck/build | Passed; `/tmp/opencode/money-paypal-reconciliation-lint.log` and `/tmp/opencode/money-paypal-reconciliation-release-build.log` |
| Legacy browser | 37 passed; `/tmp/opencode/money-paypal-reconciliation-legacy-browser.log` |
| Frozen assets | `/tmp/opencode/money-paypal-reconciliation-release-dist` |
| Full production browser | 240 passed against final release assets; `/tmp/opencode/money-paypal-reconciliation-release-browser.log` |
| Legacy syntax, strict OpenSpec, whitespace | `node --check web/app.js`, `npm run spec:validate`, `git diff --check` and new-file whitespace scan passed |
| Frozen asset SHA-256 inventory | `/tmp/opencode/money-paypal-reconciliation-assets.json` |

Service regressions were added before the missing service and initially failed.
They cover exact Expense/Shopping rule history, immutable source, read-only
preview, once-only contributions, missing/category/linked/manual blockers,
same-distance and reverse-event ambiguity, inclusive date boundary, existing-pair
protection, rollback, stale rule/workspace/review state, receipt/restart and future
reuse in both import orders without changing unrelated history.
Additional regressions verify that equal merchant metadata still advances its
review version when gaining new manual authority, and that multiple conflicting
category rules cannot masquerade as absent knowledge during future learning.

Frontend tests cover malformed pair/count/scope responses, old-workspace status,
global unknown-write locks, exact receipt hashes, verified absence without replay,
late preview invalidation, changed consent, restore and stale inventory.
The source-row validator now understands retained PayPal adapter mappings without
fabricating generic date/amount/sign columns.

Two earlier full browser runs exposed the existing five-second Vite-development
startup fixture deadline (production and reconciliation journeys passed). Its
focused checks passed; separately measured total npm-to-ready startup was 4.854s.
Only development-server startup now has a finite 15-second allowance. Host,
Origin, missing-target and production assertions are unchanged. No runtime model
or financial-operation deadline was relaxed.

## Visual direction and checks

Reading this as a private CAD cleanup workspace for one desktop user, using the
approved green/system-font language, ENERGY 1 / RHYTHM 2 / MOTION 1.

- Green identifies the one explicit correction, not categories or certainty.
- Evidence precedes the separately spaced confirmation so browsing is not consent.
- System typography supports offline mixed-script evidence; tabular cents align
  before/after values.
- Flat sections and native bounded inventory keep source context readable; no
  decorative cards, icons, imagery, external fonts or new theme system.
- Phone, middle and desktop widths share content-led vertical evidence order.
  Controls wrap and retain 44px targets; long descriptions wrap without clipping.
- Focus outlines use an immediate solid foreground token. Measurements initially
  caught the inherited translucent ring during a button-color transition; the
  scoped immediate focus rule fixes that transient low contrast too.

Craft journeys cover 320/768/1440px, 768px at 200% CSS zoom, both OS themes,
reduced motion, keyboard confirmation/cancellation, focus return, measured text/
boundary/focus contrast, targets and page overflow. All screenshot evidence is
labeled fictional. Actual OS zoom, screen-reader and final user acceptance remain
separate. Web Vitals are not measured; the existing bundle-size warning is not
a claimed performance pass.

The final eight craft measurement files report minima of **7.623:1 text**,
**4.451:1 button boundaries** and **15.531:1 visible focus**. Summary:
`/tmp/opencode/money-paypal-reconciliation-contrast-summary.json`. Final
light/320px, dark/1440px, light/768px and dark/768px-at-200%-CSS-zoom screenshots
were inspected after the complete release run. No page overflow, target-size,
focus-return, page-error or console-error assertion failed.

## Recorded click-through

`frontend/tests/browser/paypal-reconciliation.spec.ts` exercises the production
UI against persisted fictional workspaces:

- Reload inventory loads bank candidates; failed refresh retains labeled stale
  rows and disables correction.
- Inspect bank transaction opens its category/type evidence, including blocked
  entries; missing or competing funding cannot enable confirmation.
- Bank and merchant Original source row disclose retained cells. PayPal mappings
  validate as PayPal mappings, not reconstructed generic columns.
- Previous/Next charges reach every member of a 23-row inventory and retain the
  page count; controls remain outside the bounded native scroll region.
- Protected-bank consent enables preview only for that selected bank.
- Future-reuse checkbox invalidates the prior preview and displays exact scopes
  after a new preview; one-off mode explicitly warns of recurrence.
- Preview correction shows the two records' signed source money and exact
  before/after all-date actual contributions without writing.
- Inspect retained funding and lifecycle rows opens the existing Review inspector;
  returning through the navigation retains the correction preview.
- Review transaction decisions separately opens Transactions for a blocked case;
  returning retains the selected bank evidence.
- Confirmation checkbox gates Confirm reconciliation. Successful confirmation
  saves one pair, retains Shopping and produces 1743 fictional cents rather than
  3486 duplicated cents; explicit reload shows the verified empty inventory.
- Cancel correction discards confirmation and restores preview-button focus.
  Tab/Space/Enter operate preview, consent, confirmation and cancel in both themes.
- Lost replies keep the global status and lock across Overview/navigation. Return
  to PayPal reconciliation opens the real destination; exact-operation recovery
  verifies the saved receipt without a second write.
- Failed status reads remain locked. Verified absence clears the preview and
  requires a fresh explicit read rather than replay.
- Concurrent changes and restore reject stale confirmations without changing the
  newer/restored decisions.

The craft cases collect page errors and console errors and require none while
exercising the successful workflow. Expected rejected-network recovery scenarios
are asserted separately, not mistaken for silent successful saves.

## Antislop delivery gate

Scope: the new temporary reconciliation page and global recovery status, not a
claim of whole-app accessibility certification. Evidence is the original 16
reconciliation browser journeys plus six inspection regressions (246 total
browser journeys), eight contract/session units, 19 service/HTTP
regressions, complete integration results above and inspected fictional artifacts.

### Hard gate

- R-02 PASS: new page/status copy uses direct actions and contains no em dashes.
- R-03 PASS: eight craft cases assert no page overflow and 44px button/label targets.
- R-17 PASS: inventory counts and signed money are validated local service values.
- R-18 PASS: no testimonials, avatars or customer claims were introduced.
- R-23 PASS: the user approved the temporary page and evidence-first direction;
  no visual assets were created.
- R-24 PASS: the real cleanup route, Transactions and retained Review links are
  exercised in persisted browser journeys.
- R-25 PASS: final text, control and focus minima exceed their measured thresholds.
- R-26 PASS: every new control has the behavior recorded in the click-through above.
- R-27 PASS: loading, verified empty, failed/stale reads, blockers, conflicts and
  unknown outcomes have visible states and tested recovery.
- R-28 PASS: no FAQ was introduced.
- R-32 PASS: Tab/Space/Enter confirmation/cancellation and focus return pass in
  every craft layout; six additional inspection cases verify focus and viewport
  visibility after list reflow, including a solid 2px foreground keyboard outline.
- R-33 PASS: implementation is direct source patches, not source-rewriting scripts.
- R-34 PASS: all eight craft cases pass in OS-driven light and dark.
- R-35 PASS: final production assets were built and clicked through as recorded;
  successful craft workflows assert no console or page errors.
- R-36 PASS: no security/accuracy/Web-Vitals claim is invented; unmeasured limits
  and remaining acceptance gates are explicit.
- R-37 PASS: the approved green/system-font direction and 1/2/1 dials are recorded
  in OpenSpec and the visual-direction section above.
- R-38 PASS: runtime content is authoritative; fixtures and screenshots use
  explicitly fictional merchants, accounts and exact cents.
- R-39 PASS: labeled native buttons/checkboxes/links, existing pointer/disabled
  affordances and reduced-motion behavior remain; there are no new media assets.
- R-40 PASS: no media or third-party render-blocking resources were added; Web
  Vitals are explicitly not measured.

### Purpose gate

- R-01 PASS: existing green denotes explicit decisions; no gradients or glow added.
- R-04 PASS: no decorative icons were introduced.
- R-06 PASS: existing system typography serves offline mixed-script evidence.
- R-07 PASS: no decorative background grid or pattern was introduced.
- R-08 PASS: no button arrows were introduced; arrows in scope text denote mappings.
- R-09 PASS: no promotional badges or heading capsules were introduced.
- R-10 PASS: no glassmorphism was introduced.
- R-12 PASS: new sections are flat; borders separate evidence from confirmation.
- R-13 PASS: focus is a solid high-contrast outline, not decorative glow.
- R-14 PASS: inventory and evidence sections follow their different content roles,
  not equal-size feature cards.
- R-19 PASS: immediate focus feedback supports MOTION 1 without looping animation.
- R-22 PASS: no illustration was introduced.

### Liveliness

- Dials PASS: ENERGY 1 / RHYTHM 2 / MOTION 1 is declared and retained.
- Consistency PASS: compact inventory, evidence and spaced confirmation have
  different roles within the existing visual language.
- Focal point PASS: the confirmed two-record correction is the primary decision.
- Whitespace PASS: spacing separates source inspection, financial effects and consent.
- Accent PASS: green is reserved for primary action and consent.
- Motif PASS: exact signed CAD, source dates and retained evidence define the page.
- Design Read PASS: the audience, task, visual language and dials were established
  in the approved design before implementation.

### Craftsmanship and quality locks

- C-1 PASS: color, typography, layout and spacing have written purposes above.
- C-2 PASS: the recorded click-through covers every new control and recovery path.
- C-3 PASS: each section serves inventory, evidence, effects, consent or recovery.
- C-4 PASS: persisted state/race/recovery cases and eight theme/layout craft cases pass.
- C-5 PASS: financial values and verification claims have concrete local evidence.
- R-05 PASS: the layout follows the cleanup decision rather than a dashboard template.
- R-11 PASS: existing restrained control/status radii remain; no pill-card system.
- R-15 PASS: controls name inspection, preview, confirmation, cancellation or recovery.
- R-16 PASS: new copy contains no promotional AI language.
- R-20 PASS: bank versus merchant evidence and exact once-only CAD effects are the
  page's identity, rather than generic metrics.
- R-21 PASS: both existing OS-driven themes work; no theme control was deferred.
- R-29 PASS: existing neutrals, green and semantic states remain the palette.
- R-30 PASS: the page extends this application's evidence workflow, not another
  product's shell or template.
- R-31 PASS: every major visual choice has a content/readability/privacy reason.
