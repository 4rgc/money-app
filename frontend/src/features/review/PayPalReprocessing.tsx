import { useRef, useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import type { PayPalGroupDetail } from "@/lib/api/ledger-client"
import { ledgerWriteBusy, subscribeLedgerWrite } from "@/lib/state/ledger-write-lock"
import { paypalReprocessingStore as store } from "./paypal-reprocessing-store"

export function PayPalReprocessingControls({ group }: { group: PayPalGroupDetail }) {
  useSyncExternalStore(store.subscribe, store.getSnapshot)
  const busy = useSyncExternalStore(subscribeLedgerWrite, ledgerWriteBusy)
  const entry = store.entry(group.id)
  const button = useRef<HTMLButtonElement>(null)
  return <section aria-label="Re-evaluate retained PayPal evidence" className="min-w-0 space-y-3 border-y py-4 [&_button]:border-foreground/60 [&_button]:focus-visible:outline-2 [&_button]:focus-visible:outline-solid [&_button]:focus-visible:outline-foreground [&_button]:focus-visible:ring-0">
    <h3 className="font-semibold">Re-evaluate retained evidence</h3>
    <p className="wrap-anywhere text-sm">Stored policy: {group.interpretation_version ?? "not recorded"}. Browsing does not reprocess or dismiss this group. A newer policy may understand retained rows; it cannot supply absent CAD evidence.</p>
    <Button ref={button} variant="outline" className="min-h-11 h-auto whitespace-normal" disabled={busy || entry.loading}
      onClick={() => void store.preview(group.id)}>{entry.loading ? "Previewing re-evaluation…" : "Preview retained-evidence re-evaluation"}</Button>
    {entry.message && <p role="alert">{entry.message}</p>}
    {entry.preview && <div className="space-y-3">
      <p className="wrap-anywhere text-sm">Requested policy: {entry.preview.interpretation_version}. Preview for this group: {entry.preview.processed} to process, {entry.preview.unchanged} already current, {entry.preview.resolved} newly resolved, {entry.preview.remaining} still unresolved; {entry.preview.created_transactions} new merchant transactions.</p>
      <p className="text-sm text-muted-foreground">Raw imports and protected decisions remain intact. Understood funding may be reconciled; report contributions and inbox questions update together.</p>
      <label style={{ outlineColor: "var(--foreground)" }} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-sm py-2 text-sm focus-within:outline-2">
        <input className="mt-1 size-5 shrink-0 accent-primary" type="checkbox" disabled={busy} checked={entry.confirmed}
          onChange={event => store.confirm(group.id, event.target.checked)} />
        <span>I confirm re-evaluation of this retained group under the previewed policy and effects.</span>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-11 h-auto whitespace-normal" disabled={busy || !entry.confirmed}
          onClick={() => void store.apply(group.id)}>Re-evaluate this retained group</Button>
        <Button className="min-h-11" variant="outline" disabled={busy} onClick={() => {
          store.cancel(group.id); button.current?.focus()
        }}>Cancel re-evaluation</Button>
      </div>
    </div>}
  </section>
}

export function PayPalReprocessingStatus() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  if (!state.message) return null
  const ids = state.write?.payload.group_ids ?? state.result?.group_ids ?? []
  return <section aria-label="PayPal re-evaluation status" role={state.write?.status === "uncertain" ? "alert" : "status"}
    className="mb-5 min-w-0 space-y-3 rounded-md border p-4 [&_button]:border-foreground/60 [&_button]:focus-visible:outline-2 [&_button]:focus-visible:outline-solid [&_button]:focus-visible:outline-foreground [&_button]:focus-visible:ring-0">
    <p>{state.message}</p>
    {state.write && <p className="wrap-anywhere text-sm">Requested policy: {state.write.preview.interpretation_version}. {ids.length} retained group(s). The submitted scope stays frozen across navigation.</p>}
    {state.write?.status === "uncertain" && <Button className="min-h-11 h-auto whitespace-normal" variant="outline" disabled={state.checking}
      onClick={() => void store.reconcile()}>{state.checking ? "Checking exact re-evaluation…" : "Check exact re-evaluation operation"}</Button>}
    {ids.length === 1 && <a className="inline-flex min-h-11 items-center underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground"
      href={`#review?paypal-group=${encodeURIComponent(ids[0])}`}>Return to requested PayPal evidence</a>}
  </section>
}
