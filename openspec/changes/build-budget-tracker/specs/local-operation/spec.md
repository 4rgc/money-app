## ADDED Requirements

### Requirement: Keep financial data local
The system SHALL perform parsing, categorization and storage on the desktop without transmitting financial data externally. The initial web server SHALL bind only to loopback, reject cross-origin writes and serve no third-party assets.

#### Scenario: Malicious website
- **WHEN** another origin attempts a JSON mutation
- **THEN** the local server rejects the request

### Requirement: Preserve and recover data
The system SHALL persist data locally, support documented backup and restoration, and exclude private statements/databases from version control. Derived data SHALL be rebuildable from retained source and decisions.

#### Scenario: Restart
- **WHEN** the app restarts with the same database
- **THEN** committed records and review decisions remain available

### Requirement: Degrade without a model
The system SHALL allow import, review and reporting when the local decision model is unavailable; it SHALL queue unresolved classifications rather than block all work.

#### Scenario: Model offline
- **WHEN** the model service is stopped
- **THEN** existing rules and manual review remain usable without any cloud fallback

### Requirement: Deliver the modular local frontend
The frontend SHALL use Vite, React, strict TypeScript, shadcn/ui and Tailwind, with Playwright verification. Python SHALL serve built assets locally without requiring a production Node process. Feature-owned modules SHALL separate the application shell, shared UI primitives, API contracts and individual workflows; financial domain authority SHALL remain in Python/SQLite.

#### Scenario: Run a built release
- **WHEN** a previously built release starts through the local Python server without a Node process or Internet access
- **THEN** its implemented screens, local assets and API workflows remain available

#### Scenario: Develop through Vite
- **WHEN** a developer uses the loopback Vite frontend with the local backend
- **THEN** a narrowly configured proxy supports API requests without wildcard CORS or removal of Host, Origin or cross-site protections

#### Scenario: Render imported evidence safely
- **WHEN** imported text contains HTML-like content
- **THEN** it is displayed as text rather than executed, and production assets and shadcn interactions work under the tested production content security policy

### Requirement: Navigate by task
The system SHALL provide dedicated Overview, Review, Transactions, Imports and Rules screens, with optional merchant-label evaluation and diagnostics under Advanced. Navigation SHALL identify the current screen and preserve existing categorization, transaction-review and merchant-review hash entry points. Unimplemented capabilities SHALL NOT be represented as working features.

#### Scenario: Open an existing link
- **WHEN** the user opens or refreshes a supported existing hash-entry link
- **THEN** the corresponding redesigned screen opens without requiring a visit to another screen first

#### Scenario: Leave unsaved work
- **WHEN** the user navigates away from a screen with unsaved edits
- **THEN** edits are retained in the current session or the user is warned and can cancel departure rather than silently losing them

### Requirement: Provide accessible adaptive interaction states
The system SHALL provide keyboard-operable controls, visible focus, labeled inputs, accessible overlay titles and focus restoration. It SHALL follow OS light/dark preference, respect reduced motion and supplement status colors with text. Critical content/actions SHALL remain reachable at 320px width and 200% zoom, with full-text access to long evidence.

#### Scenario: Operate review with a keyboard
- **WHEN** the user opens details, changes a category, confirms and closes an overlay using the keyboard
- **THEN** controls are reachable, focus stays visible and returns to a meaningful queue item or queue control after the confirmed item leaves

#### Scenario: Narrow layout and long evidence
- **WHEN** the viewport narrows or text is enlarged with a long mixed-script description
- **THEN** navigation, full evidence and confirmation remain reachable without clipped critical controls or page-level horizontal overflow

### Requirement: Expose recoverable workflow states
Loading, empty, failure, stale and unavailable-service states SHALL identify a safe next action. Critical errors SHALL NOT rely only on transient toasts. Previously loaded data SHALL remain distinguishable from current successful results.

#### Scenario: Failed refresh
- **WHEN** a refresh fails after previously loaded data is shown
- **THEN** the screen identifies that data's loaded scope and stale status, exposes retry and does not label it as a successful result for newly selected filters

### Requirement: Preserve privacy and behavior during frontend replacement
The rewrite SHALL preserve implemented workflows, confirmed decisions, manual protections and exact integer CAD cents. It SHALL introduce no CDN assets, external fonts, telemetry, financial payload logging or persistent financial browser caches. Design artifacts, test fixtures, screenshots and traces SHALL use fictional data. Full implementation SHALL follow user approval of fictional-data layouts; default cutover SHALL follow parity checks and explicit user usability acceptance.

#### Scenario: Verify the replacement
- **WHEN** the replacement is considered for default use
- **THEN** existing capability parity, production-build behavior, security, race regressions, accessibility and reviewed visual baselines are verified, and passing tests alone do not substitute for user usability acceptance

#### Scenario: Roll back the frontend
- **WHEN** a compatible previous frontend build is restored after a UI failure
- **THEN** rollback changes assets without overwriting financial records or confirmed decisions
