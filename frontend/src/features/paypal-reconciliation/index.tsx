import { useEffect, useRef, useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import { OriginalSourceRow } from "@/components/shared/OriginalSourceRow"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { formatCadCents as formatCad } from "@/lib/money/cad"
import type { ReconciliationRow } from "@/lib/api/paypal-reconciliation"
import { ledgerWriteBusy, subscribeLedgerWrite } from "@/lib/state/ledger-write-lock"
import { reconciliationStore as store } from "./store"

const surface = "paypal-reconciliation min-w-0 space-y-3 [&_button]:border-foreground/60 [&_label]:outline-foreground"

function Evidence({ row, heading }: { row: ReconciliationRow; heading: string }) {
  return <section className="min-w-0 space-y-2 border-t pt-3" aria-label={heading}>
    <h3 className="font-semibold">{heading}</h3>
    <p className="wrap-anywhere">{row.description}</p>
    <p className="wrap-anywhere text-sm">{row.account} · {row.date} · <span className="tabular-nums">{formatCad(row.amount_cents)}</span></p>
    <p className="text-sm">{row.category} · {row.irregular ? "Irregular" : "Regular"}{row.group_name ? ` · ${row.group_name}` : ""} · {row.manual_override ? "Protected manual decision" : "Not manually protected"}</p>
    <OriginalSourceRow row={row} />
  </section>
}

export function ReconciliationStatus() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  if (!state.message) return null
  return <section aria-label="PayPal reconciliation status" role={state.write?.status === "uncertain" ? "alert" : "status"}
    className={`${surface} mb-5 rounded-md border p-4`}>
    <p>{state.message}</p>
    {state.write && <p className="wrap-anywhere text-sm">Bank transaction {state.write.payload.bank_id}: {state.write.preview.bank.description}. Submitted choices stay frozen across navigation.</p>}
    {state.write?.status === "uncertain" && <Button variant="outline" className="min-h-11 h-auto whitespace-normal" disabled={state.checking}
      onClick={() => void store.reconcile()}>Check exact reconciliation operation</Button>}
    {state.write && <a className="inline-flex min-h-11 items-center underline" href="#paypal-reconciliation">Return to PayPal reconciliation</a>}
  </section>
}

export function ReconciliationScreen() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const busy = useSyncExternalStore(subscribeLedgerWrite, ledgerWriteBusy)
  const previewButton = useRef<HTMLButtonElement>(null)
  const correctionHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (!store.getSnapshot().inventory && !store.getSnapshot().loading) void store.load() }, [])
  const inventory = state.inventory, selected = inventory?.items.find(row => row.bank.id === state.selected), preview = state.preview
  return <div className={`${surface} space-y-6`} aria-label="Temporary PayPal reconciliation">
    <p className="max-w-3xl">Temporary cleanup for bank charges already categorized as expenses. Preview the corresponding PayPal purchase, preserve its known category and explicitly reconcile both records. Browsing changes nothing.</p>
    <p className="max-w-3xl text-sm">Unsupported lifecycle or missing CAD evidence must first be reviewed through Notifications. This page cannot invent a purchase or force an ambiguous match. Linked allocations and recurring charges need separate resolution.</p>
    <Button variant="outline" className="min-h-11 h-auto whitespace-normal" disabled={busy || state.loading}
      onClick={() => void store.load()}>Reload reconciliation inventory</Button>
    {state.loading && <p role="status">Loading bank PayPal charges…</p>}
    {state.error && <p role="alert">{state.error}</p>}
    {state.stale && inventory && <p role="status">Retained inventory is stale. Reload before selecting or confirming a correction.</p>}
    {inventory && <>
      <h2 className="text-lg font-semibold">Unreconciled bank charges ({inventory.total})</h2>
      {inventory.total === 0 && <p>No bank PayPal expense candidates remain in this inventory. This does not certify unresolved PayPal evidence or new descriptions as reconciled.</p>}
      <ScrollRegion label="Bank PayPal charges" className="space-y-3">
        {inventory.items.map(item => <section key={item.bank.id} className="min-w-0 space-y-2 border-b pb-3">
          <p className="wrap-anywhere font-medium">{item.bank.description}</p>
          <p className="wrap-anywhere text-sm">{item.bank.date} · {item.bank.account} · {formatCad(item.bank.amount_cents)} · {item.bank.category}</p>
          {item.reason && <p className="text-sm">{item.reason}</p>}
          {item.bank.manual_override === 1 && <p className="text-sm">Protected bank decision: specific consent is required.</p>}
          <Button className="min-h-11 h-auto whitespace-normal" variant="outline" disabled={busy || state.stale || state.loading}
            onClick={() => {
              store.select(item.bank.id)
              requestAnimationFrame(() => {
                correctionHeading.current?.focus({ preventScroll: true })
                correctionHeading.current?.scrollIntoView({ block: "start" })
                requestAnimationFrame(() => requestAnimationFrame(() => {
                  correctionHeading.current?.scrollIntoView({ block: "start" })
                }))
              })
            }}>Inspect bank transaction {item.bank.id}</Button>
        </section>)}
      </ScrollRegion>
      <div className="flex flex-wrap items-center gap-3">
        <Button className="min-h-11" variant="outline" disabled={busy || state.loading || state.stale || inventory.offset === 0}
          onClick={() => void store.load(Math.max(0, inventory.offset - 20))}>Previous charges</Button>
        <p className="text-sm">Showing {inventory.items.length ? inventory.offset + 1 : 0}–{inventory.offset + inventory.items.length} of {inventory.total}</p>
        <Button className="min-h-11" variant="outline" disabled={busy || state.loading || state.stale || inventory.offset + inventory.items.length >= inventory.total}
          onClick={() => void store.load(inventory.offset + 20)}>Next charges</Button>
      </div>
    </>}
    {selected && <section aria-label="Reconciliation correction" className={surface}>
      <h2 ref={correctionHeading} tabIndex={-1}
        className="scroll-mt-4 text-lg font-semibold focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground">Review this correction</h2>
      <Evidence key={selected.bank.id} row={selected.bank} heading="Bank expense before correction" />
      {selected.reason && <p role="status">{selected.reason}</p>}
      {!selected.eligible && <a className="inline-flex min-h-11 items-center underline" href="#transactions">Review transaction decisions separately</a>}
      {selected.bank.manual_override === 1 && <label style={{ outlineColor: "var(--foreground)" }} className="flex min-h-11 items-start gap-3 py-2 focus-within:outline-2">
        <input type="checkbox" className="mt-1 size-5 shrink-0 accent-primary" checked={state.includeManual} disabled={busy}
          onChange={event => store.options(event.target.checked, state.remember)} />
        <span>Explicitly replace this bank transaction's protected type decision with PayPal funding.</span>
      </label>}
      <label style={{ outlineColor: "var(--foreground)" }} className="flex min-h-11 items-start gap-3 py-2 focus-within:outline-2">
        <input type="checkbox" className="mt-1 size-5 shrink-0 accent-primary" checked={state.remember} disabled={busy}
          onChange={event => store.options(state.includeManual, event.target.checked)} />
        <span>Also remember exact bank type and PayPal merchant category for future matching imports. Preview the scopes first.</span>
      </label>
      <Button ref={previewButton} className="min-h-11 h-auto whitespace-normal" variant="outline"
        disabled={busy || state.stale || state.previewing || !selected.eligible || (selected.bank.manual_override === 1 && !state.includeManual)}
        onClick={() => void store.preview()}>{state.previewing ? "Previewing correction…" : "Preview bank and merchant correction"}</Button>
      {preview && <div className="space-y-5">
        <Evidence key={preview.merchant.id} row={preview.merchant} heading="PayPal merchant purchase before correction" />
        <a className="inline-flex min-h-11 items-center underline" href={`#review?paypal-group=${preview.group_id}`}>Inspect retained funding and lifecycle rows</a>
        <section aria-label="Projected spending effects" className="space-y-2 border-y py-4">
          <h3 className="font-semibold">After confirmation</h3>
          <p>The bank becomes matched PayPal funding and retains its category metadata. The purchase remains Expense, {preview.merchant_after.category}, {preview.merchant_after.irregular ? "Irregular" : "Regular"}{preview.merchant_after.group_name ? `, ${preview.merchant_after.group_name}` : ""}.</p>
          <p className="tabular-nums">These two records, all-date actual spending: {formatCad(preview.before_cents)} before; {formatCad(preview.after_cents)} after.</p>
          <p className="text-sm">Spending uses the PayPal date ({preview.merchant.date}), not the bank posting date ({preview.bank.date}). Other coverage warnings remain applicable.</p>
          {preview.bank_type_rule && <p className="wrap-anywhere text-sm">Recorded bank type rule {preview.bank_type_rule.id}: {preview.bank_type_rule.description}, {preview.bank_type_rule.kind}. This explicit transaction correction supersedes its application here; broad rules are not deleted.</p>}
        </section>
        {preview.knowledge ? <section aria-label="Future reuse scopes" className="space-y-2 text-sm">
          <h3 className="font-semibold">Future reuse to save with this correction</h3>
          <p className="wrap-anywhere">Bank: exact “{preview.knowledge.bank_description}”, account “{preview.knowledge.bank_account}”, institution “{preview.knowledge.institution || "unspecified"}”, source type “{preview.knowledge.source_type || "any"}”, country “{preview.knowledge.country || "any"}”, outflows only → PayPal transfer.</p>
          <p className="wrap-anywhere">PayPal: exact “{preview.knowledge.merchant_description}”, account “{preview.knowledge.merchant_account}”, institution PayPal → {preview.knowledge.category}.</p>
          <p>Only type/category knowledge is remembered, not regularity or group labels. Changed descriptions, protected decisions and ambiguous funding may still require review.</p>
        </section> : <p className="text-sm">One-off correction only. Existing rules remain unchanged; the same inconsistency can recur on future imports without reusable knowledge.</p>}
        <label style={{ outlineColor: "var(--foreground)" }} className="flex min-h-11 items-start gap-3 py-2 focus-within:outline-2">
          <input type="checkbox" className="mt-1 size-5 shrink-0 accent-primary" checked={state.confirmed} disabled={busy}
            onChange={event => store.confirm(event.target.checked)} />
          <span>I confirm this bank funding, merchant metadata and the future-reuse scope shown above.</span>
        </label>
        <div className="flex flex-wrap gap-3">
          <Button className="min-h-11 h-auto whitespace-normal" disabled={busy || !state.confirmed || state.stale}
            onClick={() => void store.apply()}>Confirm reconciliation</Button>
          <Button className="min-h-11 h-auto whitespace-normal" variant="outline" disabled={busy}
            onClick={() => { store.cancel(); previewButton.current?.focus() }}>Cancel correction</Button>
        </div>
      </div>}
    </section>}
  </div>
}
