import { useEffect } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { budgetCategories } from "@/lib/api/planning"
import { formatCadCents } from "@/lib/money/cad"
import { useRecurringSession } from "./session"
import type { ObligationDraft } from "./session-store"

export function RecurringScreen() {
  const { store, state } = useRecurringSession()
  useEffect(() => { void store.load() }, [store])
  const draft = state.selected ? state.drafts[state.selected] : null
  const stale = state.loading || !!state.error || state.loaded?.month !== state.month
  const saved = draft?.id ? state.records[draft.id] : null
  const entities = state.loaded?.entity_pagination, candidates = state.loaded?.candidate_pagination
  const upcoming = state.loaded?.upcoming_scope
  return <div className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-6 [&_button]:h-auto [&_button]:max-w-full [&_button]:min-h-11 [&_button]:whitespace-normal [&_input]:min-h-11">
    <p className="max-w-3xl text-sm text-muted-foreground">Confirmed bills and subscriptions, separate from unconfirmed suggestions. Missing imports never cancel an obligation. Forecasts do not create expenses.</p>
    <div className="flex flex-wrap items-end gap-3"><Field className="max-w-56"><FieldLabel htmlFor="recurring-month">Forecast month</FieldLabel>
      <Input id="recurring-month" type="month" value={state.month} onChange={event => { if (event.target.value) store.setMonth(event.target.value) }} /></Field>
      <Button variant="outline" disabled={state.loading} onClick={() => void store.load()}>Refresh recurring payments</Button>
      <Button onClick={store.create}>Create obligation</Button></div>
    <p role="status" className="text-sm">{state.loading ? "Loading recurring payments…" : state.message}</p>
    {state.error && <Alert variant="destructive"><AlertTitle>Recurring payments unavailable</AlertTitle><AlertDescription>{state.error}</AlertDescription></Alert>}
    {state.write?.status === "uncertain" && <Alert><AlertTitle>Obligation save needs verification</AlertTitle><AlertDescription className="space-y-3">
      <p>The unresolved save remains locked across pages and selection changes.</p><Button variant="outline" disabled={state.reconciling} onClick={() => void store.reconcile()}>Check saved obligation operation</Button></AlertDescription></Alert>}
    <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-6" id="recurring-list">
        {state.loaded && (["bills", "subscriptions"] as const).map(section => <section key={section} className="space-y-3" aria-labelledby={`recurring-${section}`}>
          <h2 id={`recurring-${section}`} className="text-lg font-semibold">{section === "bills" ? "Bills" : "Subscriptions"}</h2>
          {!state.loaded![section].length ? <p className="text-sm text-muted-foreground">No confirmed {section}. Create an obligation or inspect suggestions below.</p> :
            <ScrollRegion label={`Confirmed ${section}`} reserve={32}><ul className="divide-y">{state.loaded![section].map(record =>
              <li key={record.id} className="space-y-1 py-3"><Button variant="link" className="h-auto min-h-11 max-w-full whitespace-normal px-0 text-start"
                onClick={() => store.select(record)} aria-pressed={state.selected === `id:${record.id}`}>{record.name}</Button>
                <p className="text-sm">{formatCadCents(record.amount_cents)} · {record.cadence} · {record.status === "paused" ? "Future payments stopped" : "Active"}</p>
                <p className="text-xs text-muted-foreground">Monthly equivalent {formatCadCents(record.monthly_equivalent_cents)}{record.monthly_equivalent_is_rounded ? " (approximate)" : ""} · annual {formatCadCents(record.annual_equivalent_cents)}</p></li>)}</ul></ScrollRegion>}
        </section>)}
        {entities && <div className="flex flex-wrap gap-3"><Button variant="outline" disabled={state.loading || entities.offset === 0}
          onClick={() => store.page("entities", Math.max(0, entities.offset - entities.limit))}>Previous obligations</Button>
          <p className="self-center text-sm">{entities.bills_total} bills · {entities.subscriptions_total} subscriptions. List offset {entities.offset}.</p>
          <Button variant="outline" disabled={state.loading || entities.offset + entities.limit >= Math.max(entities.bills_total, entities.subscriptions_total)}
            onClick={() => store.page("entities", entities.offset + entities.limit)}>Next obligations</Button></div>}
        {state.loaded && <details><summary className="min-h-11 py-3 font-medium">Unconfirmed suggestions ({state.loaded.candidates.length})</summary>
          <p className="text-sm text-muted-foreground">Monthly suggestions need three consecutive observed periods; yearly need two. Exact identity/category/account, a three-day calendar window and amount tolerance are evidence for review, not confirmation.</p>
          <ScrollRegion label="Unconfirmed recurring suggestions" reserve={32}><ul className="divide-y">{state.loaded.candidates.map(record =>
            <li key={record.key} className="py-3"><Button variant="link" className="h-auto min-h-11 max-w-full whitespace-normal px-0 text-start" onClick={() => store.select(record)}>Review suggestion: {record.name}</Button>
              <p className="text-sm">{record.cadence} · {formatCadCents(record.amount_cents)} · {record.account}</p><p className="text-xs text-muted-foreground">{record.reason}</p>
              <p className="text-sm">Retained evidence: {record.transaction_ids.map(id => <a key={id} className="inline-flex min-h-11 items-center px-2 underline" href={`#transactions?transaction_id=${id}`}>Transaction {id}</a>)}</p></li>)}</ul></ScrollRegion>
          {!state.loaded.candidates.length && <p className="text-sm">No supported recurring suggestions. Manual creation is still available.</p>}
          {candidates && <div className="flex flex-wrap items-center gap-3"><Button variant="outline" disabled={state.loading || candidates.offset === 0}
            onClick={() => store.page("candidates", Math.max(0, candidates.offset - candidates.limit))}>Previous suggestions</Button>
            <p className="text-sm">{candidates.total} suggestions · offset {candidates.offset}</p>
            <Button variant="outline" disabled={state.loading || candidates.offset + candidates.limit >= candidates.total}
              onClick={() => store.page("candidates", candidates.offset + candidates.limit)}>Next suggestions</Button></div>}
        </details>}
      </div>
      <section className="min-w-0 space-y-4 rounded-lg border p-4" aria-labelledby="obligation-editor-title">
        <h2 id="obligation-editor-title" className="text-lg font-semibold">{draft ? draft.id === null ? "Confirm a future obligation" : "Edit confirmed obligation" : "Select an obligation"}</h2>
        {!draft ? <p className="text-sm text-muted-foreground">Open a bill, subscription or suggestion to inspect it. New obligations begin with an explicit draft.</p> :
          <form className="space-y-4" onSubmit={event => { event.preventDefault(); void store.save() }}>
            <Field><FieldLabel htmlFor="obligation-name">Name</FieldLabel><Input id="obligation-name" value={draft.name} onChange={event => store.edit({ name: event.target.value })} /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field><FieldLabel htmlFor="obligation-section">Section</FieldLabel><select className="min-h-11 rounded-md border bg-background px-3" id="obligation-section" value={draft.section}
                onChange={event => store.edit({ section: event.target.value as ObligationDraft["section"] })}><option value="bill">Bill</option><option value="subscription">Subscription</option></select></Field>
              <Field><FieldLabel htmlFor="obligation-cadence">Cadence</FieldLabel><select className="min-h-11 rounded-md border bg-background px-3" id="obligation-cadence" value={draft.cadence}
                onChange={event => store.edit({ cadence: event.target.value as ObligationDraft["cadence"], coverageStart: event.target.value === "monthly" ? "" : draft.coverageStart })}><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></Field>
              <Field><FieldLabel htmlFor="obligation-amount">Expected amount (CAD)</FieldLabel><Input id="obligation-amount" inputMode="decimal" value={draft.amount} onChange={event => store.edit({ amount: event.target.value })} /></Field>
              <Field><FieldLabel htmlFor="obligation-anchor">Calendar anchor</FieldLabel><Input id="obligation-anchor" type="date" value={draft.anchor} onChange={event => store.edit({ anchor: event.target.value })} /></Field>
              <Field><FieldLabel htmlFor="obligation-end">End date (optional)</FieldLabel><Input id="obligation-end" type="date" value={draft.endDate} onChange={event => store.edit({ endDate: event.target.value })} /></Field>
              <Field><FieldLabel htmlFor="obligation-price-effective">Price effective date</FieldLabel><Input id="obligation-price-effective" type="date" value={draft.priceEffectiveFrom}
                aria-describedby="obligation-price-help" onChange={event => store.edit({ priceEffectiveFrom: event.target.value })} /></Field>
              {draft.cadence === "yearly" && <Field><FieldLabel htmlFor="obligation-coverage">Annual coverage start month (optional)</FieldLabel><Input id="obligation-coverage" type="month" value={draft.coverageStart} onChange={event => store.edit({ coverageStart: event.target.value })} /></Field>}
              <Field><FieldLabel htmlFor="obligation-category">Category</FieldLabel><select className="min-h-11 rounded-md border bg-background px-3" id="obligation-category" value={draft.category}
                onChange={event => store.edit({ category: event.target.value as ObligationDraft["category"] })}>{budgetCategories.map(category => <option key={category}>{category}</option>)}</select></Field>
            </div>
            <p id="obligation-price-help" className="text-sm text-muted-foreground">An existing amount change requires an explicit effective date. Earlier prices remain in history. New obligations use their anchor when no price date is set. An end date stops later estimates without deleting history.</p>
            <p className="text-sm text-muted-foreground">Calendar anchors retain their original day through short months and leap years. Linked charge evidence is retained; annual proration replaces those charges rather than adding another expense.</p>
            {saved && <p className="text-sm">Saved: {formatCadCents(saved.amount_cents)} · {saved.cadence} · anchor {saved.anchor_date} · {saved.status}. Revision {saved.revision}.</p>}
            {saved?.end_date && <p className="text-sm">Saved end date: {saved.end_date}.</p>}
            {saved && saved.price_history.length > 0 && <details><summary className="min-h-11 py-3 text-sm">Effective price history</summary>
              <ScrollRegion label="Saved effective price history" reserve={24}><table className="w-full text-sm"><caption className="sr-only">Confirmed prices by effective date</caption>
                <thead className="sticky top-0 bg-background"><tr><th scope="col" className="p-2 text-start">Effective from</th><th scope="col" className="p-2 text-end">Expected CAD</th></tr></thead>
                <tbody>{saved.price_history.map(price => <tr key={price.revision} className="border-t"><td className="p-2">{price.effective_from}</td><td className="p-2 text-end tabular-nums">{formatCadCents(price.amount_cents)}</td></tr>)}</tbody>
              </table></ScrollRegion></details>}
            {saved && saved.transaction_ids.length > 0 && <details><summary className="min-h-11 py-3 text-sm">Matched actual charge evidence ({saved.transaction_ids.length})</summary>
              <ul>{saved.transaction_ids.map(id => <li key={id}><a className="inline-flex min-h-11 items-center underline" href={`#transactions?transaction_id=${id}`}>Transaction {id}</a>
                <span className="text-xs text-muted-foreground"> · {saved.explicit_transaction_ids.includes(id) ? "Explicitly linked" : "Derived exact-scope match"}</span></li>)}</ul></details>}
            {saved?.price_changes.map(change => <Alert key={change.transaction_id}><AlertTitle>Price evidence needs review</AlertTitle><AlertDescription>
              Saved expectation {formatCadCents(change.expected_cents)}, observed {formatCadCents(change.actual_cents)}.
              <a className="inline-flex min-h-11 items-center px-2 underline" href={`#transactions?transaction_id=${change.transaction_id}`}>Inspect transaction {change.transaction_id}</a>
              Changing the amount requires an explicit save.</AlertDescription></Alert>)}
            {state.conflict && <Alert><AlertTitle>Saved obligation changed</AlertTitle><AlertDescription className="space-y-3"><p>Refresh and compare the saved values above with your retained draft.</p>
              <Button variant="outline" disabled={stale || !!state.write || !state.rebaseReady} onClick={store.rebase}>Keep draft on loaded revision</Button></AlertDescription></Alert>}
            <Button type="submit" disabled={stale || !!state.write || state.conflict}>{state.selected?.startsWith("candidate:") ? "Confirm suggestion" : "Save obligation"}</Button>
            {draft.id !== null && draft.status === "active" && <div className="space-y-3 border-t pt-3"><Button type="button" variant="outline" disabled={!!state.write || stale} onClick={store.requestCancellation}>Cancel future payments</Button>
              {state.cancellation && <Alert><AlertTitle>Stop future estimates for this obligation?</AlertTitle><AlertDescription className="space-y-3"><p>This saves the displayed draft as paused. Existing charges and source history remain intact. Missing imports never trigger this action automatically.</p>
                <Button type="button" disabled={!!state.write || stale} onClick={() => void store.save(true)}>Confirm stop future payments</Button>
                <Button type="button" variant="outline" onClick={store.cancelCancellation}>Keep active</Button></AlertDescription></Alert>}</div>}
            {draft.id !== null && draft.status === "paused" && <Button type="button" variant="outline" disabled={!!state.write} onClick={() => store.edit({ status: "active" })}>Resume in draft</Button>}
          </form>}
      </section>
    </div>
    {state.loaded && <section className="space-y-3" aria-labelledby="recurring-upcoming-title"><h2 id="recurring-upcoming-title" className="text-lg font-semibold">Confirmed obligations from {state.loaded.month}{stale ? " (stale)" : ""}</h2>
      {upcoming && <p className="text-sm">Forecast {upcoming.from_date} through {upcoming.to_date} · {upcoming.horizon_months} calendar months. Estimates are not booked expenses.</p>}
      {!state.loaded.upcoming_estimates.length ? <p>No confirmed payments scheduled in this loaded month.</p> :
        <ScrollRegion label="Scheduled obligations" reserve={32}><ul className="divide-y">{state.loaded.upcoming_estimates.map(item => <li key={`${item.obligation_id}:${item.date}`} className="flex flex-wrap justify-between gap-3 py-3">
          <span>{item.date} · {item.name}<span className="block text-xs text-muted-foreground">{item.status === "actual" ? "Actual matched" : "Estimate · coverage unknown"}</span></span>
          <span className="tabular-nums">{formatCadCents(item.amount_cents)}</span></li>)}</ul></ScrollRegion>}
      {upcoming && <div className="flex flex-wrap items-center gap-3"><Button variant="outline" disabled={state.loading || upcoming.offset === 0}
        onClick={() => store.page("upcoming", Math.max(0, upcoming.offset - upcoming.limit))}>Previous scheduled payments</Button>
        <p className="text-sm">{upcoming.total} scheduled occurrences · offset {upcoming.offset}</p>
        <Button variant="outline" disabled={state.loading || upcoming.offset + upcoming.limit >= upcoming.total}
          onClick={() => store.page("upcoming", upcoming.offset + upcoming.limit)}>Next scheduled payments</Button></div>}</section>}
  </div>
}
