import { useEffect, useMemo, useRef, useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import { OriginalSourceRow } from "@/components/shared/OriginalSourceRow"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { formatCadCents } from "@/lib/money/cad"
import type { RuleScope } from "@/lib/api/rule-lifecycle"
import { ledgerWriteBusy, subscribeLedgerWrite } from "@/lib/state/ledger-write-lock"
import { ruleLifecycleStore as store } from "./lifecycle-store"

export function RuleLifecyclePanel({ kind, source, fingerprint, id, revision, name, stale = false }: {
  kind: "category" | "type"; source: "ledger" | "samples"; fingerprint?: string
  id: number; revision: number; name: string; stale?: boolean
}) {
  const scope = useMemo<RuleScope>(() => ({ rule_kind: kind, source, source_hash: fingerprint, rule_id: id, revision }),
    [kind, source, fingerprint, id, revision])
  useSyncExternalStore(store.subscribe, store.getSnapshot)
  const busy = useSyncExternalStore(subscribeLedgerWrite, ledgerWriteBusy)
  const entry = store.entry(scope), page = entry.page
  const deleteButton = useRef<HTMLButtonElement>(null)
  useEffect(() => { void store.load(scope) }, [scope])
  const current = page?.view === entry.view && page.offset === entry.offset && !entry.message && !entry.loading
  return <section className="min-w-0 space-y-5 border-t pt-5 [&_button]:border-foreground/60 [&_button]:focus-visible:outline-2 [&_button]:focus-visible:outline-solid [&_button]:focus-visible:outline-foreground [&_button]:focus-visible:ring-0 [&_summary]:focus-visible:outline-foreground" aria-label={`${kind === "category" ? "Category" : "Type"} rule transactions and deletion`}>
    <section className="min-w-0 space-y-3" aria-label="Rule transaction inspection">
      <h3 className="font-semibold">{source === "samples" ? "Prepared sample evidence" : "Transactions for this rule"}</h3>
      <div className="flex flex-wrap gap-2">
        <Button variant={entry.view === "applied" ? "secondary" : "outline"} className="min-h-11 h-auto whitespace-normal"
          aria-pressed={entry.view === "applied"} onClick={() => void store.load(scope, "applied", 0)}>Currently classified by this rule</Button>
        <Button variant={entry.view === "matches" ? "secondary" : "outline"} className="min-h-11 h-auto whitespace-normal"
          aria-pressed={entry.view === "matches"} onClick={() => void store.load(scope, "matches", 0)}>Matches current scope</Button>
        <Button variant="outline" className="min-h-11" disabled={entry.loading}
          onClick={() => void store.load(scope, entry.view, 0, true)}>Refresh this view</Button>
      </div>
      <p className="text-sm text-muted-foreground">Recorded provenance identifies current applications. A scope match alone does not prove this rule was used or permit overwriting a protected decision.</p>
      {source === "samples" && <p className="text-sm">These are hash-bound prepared descriptions, not imported purchases. They have no ledger dates, accounts or CAD amounts.</p>}
      {entry.loading && <p role="status">Loading rule evidence…</p>}
      {entry.message && <p role="alert">{entry.message}</p>}
      {page && !current && <p className="text-sm font-medium">Previously loaded {page.view === "applied" ? "applications" : "matches"}, page {Math.floor(page.offset / page.limit) + 1}, are stale. Refresh before continuing.</p>}
      {current && page && <>
        <p role="status" className="text-sm">{page.total} {source === "samples" ? "evidence rows" : "transactions"} in this view. {page.counts.applied} recorded applications; {page.counts.matching} current matches; {page.counts.protected} protected matches.</p>
        {!page.items.length && <p>No {entry.view === "applied" ? "recorded current applications" : "current scope matches"} for this rule.</p>}
        <ScrollRegion label="Rule evidence results" reserve={120}>
          <ul className="space-y-4">
            {page.items.map(row => <li key={row.transaction_id ?? row.evidence_id} className="min-w-0 space-y-2 border-b pb-4 last:border-0">
              <p className="wrap-anywhere font-medium">{row.description}</p>
              {row.record_kind === "transaction" && row.amount_cents !== null
                ? <dl className="grid min-w-0 gap-2 text-sm sm:grid-cols-2">
                  <div><dt>Imported date</dt><dd>{row.date}</dd></div>
                  <div><dt>Account</dt><dd className="wrap-anywhere">{row.account}</dd></div>
                  <div><dt>Signed CAD amount</dt><dd className="tabular-nums">{formatCadCents(row.amount_cents)}</dd></div>
                  <div><dt>Category / type</dt><dd>{row.category} / {row.transaction_type}</dd></div>
                </dl> : <p className="wrap-anywhere text-sm">Sample evidence: {row.evidence_id} · {row.category}</p>}
              <p className="text-sm">{row.reason}</p>
              {row.transaction_id !== null && row.account !== null &&
                <OriginalSourceRow key={row.transaction_id} row={{ id: row.transaction_id, account: row.account }} />}
            </li>)}
          </ul>
        </ScrollRegion>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" className="min-h-11" disabled={page.offset === 0}
            onClick={() => void store.load(scope, entry.view, Math.max(0, page.offset - page.limit))}>Previous evidence page</Button>
          <span className="text-sm">Page {Math.floor(page.offset / page.limit) + 1}</span>
          <Button variant="outline" className="min-h-11" disabled={page.offset + page.limit >= page.total}
            onClick={() => void store.load(scope, entry.view, page.offset + page.limit)}>Next evidence page</Button>
        </div>
      </>}
    </section>
    <section className="space-y-3" aria-label="Delete saved rule">
      <h3 className="font-semibold">Delete this rule</h3>
      <p className="text-sm text-muted-foreground">Unlike Pause/Disable, deletion removes the rule from normal lists and future reuse. Audit history remains. Eligible derived classifications are reopened; manual and linked decisions stay protected.</p>
      <Button ref={deleteButton} variant="outline" className="min-h-11" disabled={busy || stale || entry.previewing}
        onClick={() => void store.preview(scope)}>{entry.previewing ? "Preparing deletion preview…" : "Preview rule deletion"}</Button>
      {entry.deleteMessage && <p role="alert">{entry.deleteMessage}</p>}
      {entry.preview && <div className="space-y-3">
        <p className="text-sm">Deletion preview: {entry.preview.impacts.pending} pending, {entry.preview.impacts.derived} derived, {entry.preview.impacts.protected} protected decisions. These effects are separate from current match counts.</p>
        <label style={{ outlineColor: "var(--foreground)" }} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-sm py-2 text-sm focus-within:outline-2">
          <input className="mt-1 size-5 shrink-0 accent-primary" type="checkbox" checked={entry.confirmed} disabled={busy || stale}
            onChange={event => store.confirm(scope, event.target.checked)} />
          <span className="wrap-anywhere">I confirm deletion of {name} and its previewed effects.</span>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button variant="destructive" className="min-h-11" disabled={busy || stale || !entry.confirmed}
            onClick={() => void store.remove(scope)}>Delete rule</Button>
          <Button variant="outline" className="min-h-11" disabled={busy} onClick={() => {
            store.cancel(scope); deleteButton.current?.focus()
          }}>Cancel deletion</Button>
        </div>
      </div>}
    </section>
  </section>
}
