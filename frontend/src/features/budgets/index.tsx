import { useEffect } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { budgetCategories } from "@/lib/api/planning"
import { formatCadCents } from "@/lib/money/cad"
import { useBudgetsSession } from "./session"
import { UpcomingObligations } from "@/components/shared/UpcomingObligations"
import { adjacentMonth } from "@/lib/planning/calendar"
import { BudgetComparison } from "@/components/shared/BudgetComparison"
import { IrregularPlans } from "./IrregularPlans"

export function BudgetsScreen() {
  const { store, state, entry } = useBudgetsSession()
  useEffect(() => { void store.load(state.month) }, [store, state.month])
  const draft = entry.draft, locked = !!entry.write
  const unresolved = Object.entries(state.entries).filter(([, value]) => value.write)
  return <div className="mx-auto flex w-full min-w-0 max-w-5xl flex-col gap-6 [&_button]:h-auto [&_button]:max-w-full [&_button]:min-h-11 [&_button]:whitespace-normal [&_input]:min-h-11">
    <p className="max-w-3xl text-sm text-muted-foreground">Plan a future month in CAD. Category targets cover regular spending. A plan does not create expenses or predict your take-home income.</p>
    <div className="flex flex-wrap items-end gap-3">
      <Field className="max-w-56"><FieldLabel htmlFor="budget-month">Budget month</FieldLabel>
        <Input id="budget-month" type="month" value={state.month} onChange={event => { if (event.target.value) store.setMonth(event.target.value) }} /></Field>
      <Button variant="outline" disabled={entry.loading || locked} onClick={() => void store.load()}>Load saved budget</Button>
      <Button variant="outline" onClick={() => store.setMonth(adjacentMonth(state.month, -1))}>Previous month</Button>
      <Button variant="outline" onClick={() => store.setMonth(adjacentMonth(state.month, 1))}>Next month</Button>
      <Button variant="outline" disabled={!draft || locked || entry.loading || entry.copyLoading} onClick={() => void store.previewCopy()}>Preview previous month</Button>
    </div>
    <div role="status" className="text-sm">{entry.loading ? `Loading ${state.month} budget…` : entry.message}</div>
    {unresolved.filter(([selected]) => selected !== state.month).map(([selected, value]) =>
      <Alert key={selected}><AlertTitle>{selected} budget save {value.write?.status === "pending" ? "pending" : "unresolved"}</AlertTitle>
        <AlertDescription><Button variant="outline" onClick={() => store.setMonth(selected)}>Open {selected} recovery</Button></AlertDescription></Alert>)}
    {entry.error && <Alert variant="destructive"><AlertTitle>Saved budget unavailable</AlertTitle><AlertDescription>{entry.error} Any displayed saved values are stale.</AlertDescription></Alert>}
    {entry.write?.status === "uncertain" && <Alert><AlertTitle>Budget save needs verification</AlertTitle>
      <AlertDescription className="space-y-3"><p>{entry.message}</p><Button variant="outline" disabled={entry.reconciling} onClick={() => void store.reconcile()}>Check saved operation</Button></AlertDescription></Alert>}
    {entry.conflict && <Alert><AlertTitle>Your draft and saved revision differ</AlertTitle>
      <AlertDescription className="space-y-3"><p>Load saved values to compare before keeping or replacing your draft. Copy-source changes require a fresh copy preview.</p>
        <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={entry.loading || locked} onClick={() => void store.load()}>Load current saved values</Button>
          <Button variant="outline" disabled={entry.loading || locked || !!entry.error || !entry.rebaseReady} onClick={store.rebase}>Keep draft on loaded revision</Button>
          <Button variant="outline" disabled={entry.loading || locked || !entry.rebaseReady} onClick={store.discard}>Replace draft with saved values</Button></div></AlertDescription></Alert>}
    {entry.copyPreview && <section className="space-y-3 rounded-lg border p-4" aria-labelledby="budget-copy-title">
      <h2 id="budget-copy-title" className="text-lg font-semibold">Copy preview: {entry.copyPreview.month}</h2>
      <p>Source revision {entry.copyPreview.revision}. Planned income: {entry.copyPreview.planned_income_cents === null ? "Not set" : formatCadCents(entry.copyPreview.planned_income_cents)}. Explicit targets: {formatCadCents(entry.copyPreview.target_total_cents)}.</p>
      <ul>{Object.entries(entry.copyPreview.category_targets).map(([category, cents]) => <li key={category}>{category}: {formatCadCents(cents)}</li>)}</ul>
      <Button variant="outline" disabled={locked} onClick={store.useCopy}>Use in this draft</Button>
      <p className="text-sm text-muted-foreground">Using this replaces your current form values, including unsaved edits. It does not save either month.</p>
    </section>}
    {draft && <form onSubmit={event => { event.preventDefault(); void store.save() }} className="space-y-6">
      <section className="space-y-3" aria-labelledby="budget-income-title">
        <h2 id="budget-income-title" className="text-lg font-semibold">Your monthly plan</h2>
        <Field className="max-w-xs"><FieldLabel htmlFor="budget-income">Planned net income (CAD, optional)</FieldLabel>
          <Input id="budget-income" inputMode="decimal" value={draft.income} onChange={event => store.edit({ income: event.target.value })} aria-describedby="budget-unset-help" /></Field>
        <p id="budget-unset-help" className="text-sm text-muted-foreground">Blank means not set. Enter 0 only when you intend a zero target. Use up to two decimal places.</p>
      </section>
      <section className="space-y-3" aria-labelledby="budget-target-title">
        <h2 id="budget-target-title" className="text-lg font-semibold">Regular category targets</h2>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-3">{budgetCategories.map(category =>
          <Field key={category}><FieldLabel htmlFor={`budget-${category}`}>{category} (CAD, optional)</FieldLabel>
            <Input id={`budget-${category}`} inputMode="decimal" value={draft.targets[category] ?? ""}
              onChange={event => store.edit({ targets: { ...draft.targets, [category]: event.target.value } })} /></Field>)}</div>
      </section>
      <div className="flex flex-wrap gap-3"><Button type="submit" disabled={locked || entry.loading || !!entry.error || entry.conflict}>Save budget</Button>
        <Button type="button" variant="outline" disabled={locked || entry.loading} onClick={store.discard}>Discard draft</Button></div>
      <p className="text-sm text-muted-foreground">Drafts stay in this app session when you change month or page. Later edits during a save remain unsaved.</p>
    </form>}
    {entry.saved && <section className="space-y-3 border-t pt-4" aria-labelledby="budget-saved-title">
      <h2 id="budget-saved-title" className="text-lg font-semibold">Saved plan: {entry.saved.month}</h2>
      <dl className="grid gap-3 sm:grid-cols-2">
        <div><dt>Planned net income</dt><dd className="tabular-nums">{entry.saved.planned_income_cents === null ? "Not set" : formatCadCents(entry.saved.planned_income_cents)}</dd></div>
        <div><dt>Explicit regular targets</dt><dd className="tabular-nums">{formatCadCents(entry.saved.target_total_cents)}</dd></div>
        <div><dt>Unallocated planned capacity</dt><dd className="tabular-nums">{entry.saved.planned_capacity_cents === null ? "Set planned net income to calculate" : formatCadCents(entry.saved.planned_capacity_cents)}</dd></div>
      </dl>
      <p className="text-sm text-muted-foreground">Saved planned income less explicit category targets only. This is not actual remaining money. Untargeted categories and irregular commitments are not reserved here; recurring costs are not added a second time.</p>
      <ul className="text-sm">{Object.entries(entry.saved.category_targets).map(([category, cents]) => <li key={category}>{category}: {formatCadCents(cents)}</li>)}</ul>
    </section>}
    <p className="text-sm text-muted-foreground">A stable spending baseline is unavailable because imports do not verify complete calendar coverage. Manual targets remain available.</p>
    <UpcomingObligations month={state.month} />
    <BudgetComparison month={state.month} revision={entry.saved?.revision ?? 0} />
    <IrregularPlans />
  </div>
}
