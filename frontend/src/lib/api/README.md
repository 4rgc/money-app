# Local API boundary

`client.ts` composes `transport.ts` with focused ledger, categorization, and
merchant-review route clients.
Nothing calls it automatically: screens remain placeholders until their own
workflow task integrates a request. It sends JSON writes with `no-store`,
disallows redirects, never logs payloads, and does not retry mutations.

Every JSON success is parsed by the route-family contracts before it reaches
callers. IDs and CAD cents must be safe integers. A known 409 is a conflict;
client/network failures after a write are uncertain and must be reconciled
before another submit. Error messages intentionally omit server response
bodies.

Categorization sample state must be keyed from `sources.samples.source_hash`
returned by categorization info. A missing/null hash means sample state cannot
be opened. Ledger state does not use a sample hash. Sample approval still relies
on the server's source-hash compare-and-set as its final authority; group IDs
are not treated as source fingerprints. Sample categorization client methods
require the current fingerprint as a caller context and deliberately do not
transmit it as a request field because the existing routes do not accept one.
Re-read info before a consequential workflow; only the server's existing CAS
can determine whether a source-bound mutation is still current.

Uncertain-write markers are in-memory only. If a tab closes, the next workflow
must load current server state before enabling another consequential submit;
there is intentionally no browser-persisted retry queue.

Financial data exists only in memory while a caller uses it. No browser storage,
service worker cache, telemetry, or automatic fetch is introduced here.
