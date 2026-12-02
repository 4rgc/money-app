import { useEffect } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldLabel } from "@/components/ui/field"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { formatCadCents } from "@/lib/money/cad"
import { useGroupsSession } from "./session"
export function IrregularPlans() {
  const { store, state } = useGroupsSession()
  useEffect(() => { void store.load() }, [store])
  const draft = state.selected ? state.drafts[state.selected] : null
  const saved = state.records.find(row => row.id === draft?.id)
  return <section className="min-w-0 space-y-4 border-t pt-4" aria-labelledby="irregular-plans-title">
    <h2 id="irregular-plans-title" className="text-lg font-semibold">Irregular group plans</h2>
    <p className="text-sm text-muted-foreground">Separate from regular category targets. Use the exact Group label assigned to irregular transactions. Before completion, prorated spending uses the larger of plan and net actual; after completion it uses net actual. Known categories stay intact; any plan remainder is explicitly unallocated.</p>
    <div className="flex flex-wrap gap-3"><Button variant="outline" onClick={store.create}>Create irregular group plan</Button>
      <Button variant="outline" disabled={state.loading} onClick={() => void store.load()}>Refresh group plans</Button></div>
    <p role="status">{state.loading ? "Loading irregular plans…" : state.message}</p>
    {state.error && <p role="alert">{state.error}</p>}
    {state.loaded && !state.records.length && <p>No irregular plans yet. A group plan does not create actual expenses.</p>}
    {state.records.length > 0 && <ScrollRegion label="Saved irregular group plans" reserve={32}><ul className="divide-y">{state.records.map(row =>
      <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-2"><Button variant="link" className="h-auto min-h-11 max-w-full whitespace-normal px-0 text-start"
        onClick={() => store.select(row)}>{row.name}</Button><span className="text-sm">{row.start_year} · {formatCadCents(row.planned_cents)} planned · {row.complete ? "Complete" : "In progress"}</span></li>)}</ul></ScrollRegion>}
    {state.write?.status === "uncertain" && <Alert><AlertTitle>Group save needs verification</AlertTitle><AlertDescription className="space-y-3">
      <p>{state.message}</p><Button variant="outline" disabled={state.reconciling} onClick={() => void store.reconcile()}>Check saved group operation</Button></AlertDescription></Alert>}
    {draft && <form className="space-y-4 rounded-lg border p-4" onSubmit={event => { event.preventDefault(); void store.save() }}>
      <h3 className="font-semibold">{draft.id === null ? "New irregular plan" : "Edit irregular plan"}</h3>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <Field><FieldLabel htmlFor="group-plan-name">Exact group label</FieldLabel><Input id="group-plan-name" value={draft.name} readOnly={draft.id !== null} onChange={event => store.edit({ name: event.target.value })} /></Field>
        <Field><FieldLabel htmlFor="group-plan-year">Starting calendar year</FieldLabel><Input id="group-plan-year" inputMode="numeric" value={draft.year} onChange={event => store.edit({ year: event.target.value })} /></Field>
        <Field><FieldLabel htmlFor="group-plan-amount">Total planned amount (CAD)</FieldLabel><Input id="group-plan-amount" inputMode="decimal" value={draft.amount} onChange={event => store.edit({ amount: event.target.value })} /></Field>
      </div>
      <label className="flex min-h-11 items-center gap-3"><input type="checkbox" checked={draft.complete} onChange={event => store.edit({ complete: event.target.checked })} />
        Mark complete on save (use net actual instead of the planned minimum)</label>
      {saved && <p className="text-sm">Saved revision {saved.revision}: {saved.start_year} · {formatCadCents(saved.planned_cents)} · {saved.complete ? "Complete" : "In progress"}.</p>}
      {state.conflict && <Alert><AlertTitle>Group plan changed elsewhere</AlertTitle><AlertDescription className="space-y-3"><p>Refresh saved plans, compare, and explicitly choose whether to retain your draft.</p>
        <Button variant="outline" disabled={state.loading || !!state.error || !!state.write || !state.rebaseReady} onClick={() => store.rebase(true)}>Keep group draft on loaded revision</Button>
        <Button variant="outline" disabled={state.loading || !!state.error || !!state.write || !state.rebaseReady} onClick={() => store.rebase(false)}>Use saved group values</Button></AlertDescription></Alert>}
      <Button type="submit" disabled={state.loading || !!state.error || !!state.write || state.conflict}>Save group plan</Button>
      <p className="text-xs text-muted-foreground">Saving changes derived proration, not raw imports. Group names cannot be renamed after creation.</p>
    </form>}
  </section>
}
