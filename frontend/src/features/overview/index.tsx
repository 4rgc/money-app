import { useEffect } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { sameScope, type ReportScope } from "@/lib/api/dashboard"
import { formatCadCents } from "@/lib/money/cad"
import { useOverviewSession } from "./session"
import { MonthlyTrend } from "./MonthlyTrend"
import { ContributionDetails } from "./ContributionDetails"
import { UpcomingObligations } from "@/components/shared/UpcomingObligations"
import { BudgetComparison } from "@/components/shared/BudgetComparison"

function describeScope(scope: ReportScope) {
  return `${scope.month} · ${scope.include_irregular ? "All spending (including irregular)" : "Regular only"} · ${scope.basis === "actual" ? "Actual" : "Prorated"}`
}
export function OverviewScreen() {
  const { store, state } = useOverviewSession()
  useEffect(() => {
    if (!store.getSnapshot().loaded) void store.load()
    const refresh = () => { void store.load() }
    window.addEventListener("ledger-transactions-updated", refresh)
    window.addEventListener("planning-updated", refresh)
    return () => {
      window.removeEventListener("ledger-transactions-updated", refresh)
      window.removeEventListener("planning-updated", refresh)
    }
  }, [store])
  const report = state.loaded?.report
  const stale = !!report && (state.loading || !!state.error || !sameScope(report.scope, state.scope))
  const coverage = report?.coverage
  const hasCoverageIssues = coverage && (coverage.unreviewed_count > 0 || coverage.omitted_count > 0 ||
    coverage.unknown_import_count > 0 || coverage.paypal_unresolved_count > 0 || coverage.paypal_overlap_count > 0 ||
    coverage.foreign_rate_unavailable_count > 0 || coverage.planning_review_reasons.length > 0)
  return <div className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-6 [&_button]:h-auto [&_button]:max-w-full [&_button]:min-h-11 [&_button]:whitespace-normal [&_input]:min-h-11">
    <section aria-label="Report filters" className="flex min-w-0 flex-wrap items-end gap-4">
      <Field className="max-w-56"><FieldLabel htmlFor="overview-month">Month</FieldLabel>
        <Input id="overview-month" type="month" value={state.scope.month} onChange={event => { if (event.target.value) store.setScope({ ...state.scope, month: event.target.value }) }} /></Field>
      <fieldset className="space-y-1"><legend className="text-sm font-medium">Spending</legend><div className="flex flex-wrap gap-2">
        <Button variant="outline" aria-pressed={!state.scope.include_irregular} onClick={() => store.setScope({ ...state.scope, include_irregular: false })}>Regular only</Button>
        <Button variant="outline" aria-pressed={state.scope.include_irregular} onClick={() => store.setScope({ ...state.scope, include_irregular: true })}>All spending</Button></div></fieldset>
      <fieldset className="space-y-1"><legend className="text-sm font-medium">Attribution basis</legend><div className="flex flex-wrap gap-2">
        <Button variant="outline" aria-pressed={state.scope.basis === "actual"} onClick={() => store.setScope({ ...state.scope, basis: "actual" })}>Actual</Button>
        <Button variant="outline" aria-pressed={state.scope.basis === "prorated"} onClick={() => store.setScope({ ...state.scope, basis: "prorated" })}>Prorated</Button></div></fieldset>
      <Button variant="outline" disabled={state.loading} onClick={() => void store.load()}>Refresh report</Button>
    </section>
    {(state.loading || state.error || (report && !sameScope(report.scope, state.scope))) &&
      <p data-testid="overview-requested-scope" className="text-sm text-muted-foreground">Requested: {describeScope(state.scope)}.</p>}
    <div role="status" aria-live="polite" className={state.loading ? "text-sm" : "sr-only"}>{state.loading ? `Loading ${describeScope(state.scope)}…` : !state.error && report ? "Report loaded." : null}</div>
    {state.error && <Alert variant="destructive"><AlertTitle>Could not refresh the report</AlertTitle>
      <AlertDescription className="space-y-2"><p>{state.error} {report ? "The last loaded report below is stale." : "No report has been loaded."}</p>
        <Button variant="outline" onClick={() => void store.load()}>Retry current filters</Button></AlertDescription></Alert>}
    {report && coverage && <>
      <section aria-labelledby="overview-report-title" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2"><h2 id="overview-report-title" className="text-lg font-semibold">Net spending</h2>
          {stale && <Badge variant="outline">Stale report</Badge>}
          {(coverage.incomplete || !coverage.calendar_coverage_verified) && <Badge variant="outline">Incomplete report</Badge>}</div>
        <p data-testid="overview-loaded-scope" className="text-sm text-muted-foreground">{stale ? "Last loaded" : "Loaded"}: {describeScope(report.scope)}{stale ? ". Not current results." : "."}</p>
        <div className="border-y py-4"><p className="text-sm text-muted-foreground">{report.scope.basis === "prorated" ? "Net spending with monthly allocations" : "Observed net spending"} · CAD</p>
          <p data-testid="overview-total" className="break-all text-3xl font-semibold tabular-nums">{formatCadCents(report.total_cents)}</p>
          {report.unallocated_plan_cents !== 0 && <p className="text-sm">Includes {formatCadCents(report.unallocated_plan_cents)} of unallocated plan remainder, not booked actual expenses.</p>}
          <Button variant="link" className="min-h-11 px-0" disabled={stale} onClick={() => store.openContributions({}, "Net spending", report.total_cents)}>Inspect all contributions</Button>
          {report.comparison.difference_cents !== null && <p className="text-sm">{formatCadCents(report.comparison.difference_cents)} change from {report.comparison.previous_month}
            {report.comparison.percent_change === null ? ". Percentage unavailable." : ` (${report.comparison.percent_change.toLocaleString("en-CA", { maximumFractionDigits: 1 })}%).`}
            {!report.comparison.comparable && " Provisional comparison; coverage is not comparable."}</p>}
        </div>
        {!report.available_months.includes(report.scope.month) && <div className="space-y-2">
          <p>No imported observations in this selected month. The observed total is not proof of zero spending.</p>
          {report.latest_observed_month ? <Button variant="outline" onClick={() => store.setScope({ ...state.scope, month: report.latest_observed_month! })}>View latest observed month: {report.latest_observed_month}</Button> :
            <a className="inline-flex min-h-11 items-center underline" href="#imports">Import a statement</a>}</div>}
      </section>
      {hasCoverageIssues ? <Alert className="bg-muted" role="note"><AlertTitle>Review and coverage</AlertTitle>
        <AlertDescription className="space-y-2">
          {!coverage.calendar_coverage_verified && <p>Imports do not verify complete calendar coverage. Missing statements and unreviewed classifications may change these totals.</p>}
          <ul className="list-inside list-disc">
            {coverage.unreviewed_count > 0 && <li>{coverage.unreviewed_count} transactions need review.</li>}
            {coverage.omitted_count > 0 && <li>{coverage.omitted_count} source rows were skipped; their amounts are not included.</li>}
            {coverage.unknown_import_count > 0 && <li>Coverage is unknown for {coverage.unknown_import_count} older imports.</li>}
            {coverage.paypal_unresolved_count > 0 && <li>{coverage.paypal_unresolved_count} PayPal groups need processing review.</li>}
            {coverage.paypal_overlap_count > 0 && <li>{coverage.paypal_overlap_count} PayPal processing conflicts may include overlapping contributions.</li>}
            {coverage.foreign_rate_unavailable_count > 0 && <li>{coverage.foreign_rate_unavailable_count} foreign-currency {coverage.foreign_rate_unavailable_count === 1 ? "row has" : "rows have"} no exchange rate yet, so the CAD value is unavailable and not counted in these totals.</li>}
            {coverage.planning_review_reasons.map(reason => <li key={reason}>{reason}</li>)}
          </ul>
          {(coverage.paypal_unresolved_count > 0 || coverage.paypal_overlap_count > 0) &&
            <Button variant="outline" onClick={() => window.dispatchEvent(new Event("open-paypal-notifications"))}>Open PayPal notifications</Button>}
          <a href="#transaction-review" className="inline-flex min-h-11 items-center rounded-sm underline underline-offset-4">Review unreviewed transactions</a>
      </AlertDescription></Alert> : !coverage.calendar_coverage_verified && <p role="note" className="text-sm text-muted-foreground">Calendar coverage is unverified; imported observations do not prove a complete month.</p>}
      <MonthlyTrend report={report} category={state.category} onCategory={store.setCategory} disabled={stale}
        onMonth={(selected, cents) => store.openMonthContributions(selected, state.category, cents)} />
      <section className="min-w-0 space-y-3" aria-labelledby="overview-categories-title">
        <h2 id="overview-categories-title" className="text-lg font-semibold">Which categories changed?</h2>
        <p className="text-sm text-muted-foreground">Signed net amounts include refunds and explicit planning buckets. The previous month is an observed comparison, not a complete-coverage baseline.</p>
        {!report.categories.length ? <p>No category contributions in this scope. Try another observed month or All spending. Coverage warnings still apply.</p> :
          <ScrollRegion label="Spending by category" reserve={32}><table className="w-full text-sm">
            <caption className="sr-only">Category spending compared with {report.comparison.previous_month}</caption>
            <thead className="sticky top-0 bg-background"><tr><th scope="col" className="p-3 text-start">Category</th><th scope="col" className="p-3 text-end">{report.scope.month}</th><th scope="col" className="p-3 text-end">{report.comparison.previous_month} observed</th><th scope="col" className="p-3 text-end">Change</th></tr></thead>
            <tbody>{report.categories.map(category => <tr key={category.category} className="border-t">
              <th scope="row" className="p-3 text-start"><Button className="h-auto min-h-11 whitespace-normal px-0 text-start" variant="link" disabled={stale}
                onClick={() => store.openContributions({ category: category.category }, category.category, category.total_cents)}>{category.category}</Button></th>
              <td className="whitespace-nowrap p-3 text-end tabular-nums">{formatCadCents(category.total_cents)}</td>
              <td className="whitespace-nowrap p-3 text-end tabular-nums">{category.previous_total_cents === null ? "Unknown" : formatCadCents(category.previous_total_cents)}</td>
              <td className="whitespace-nowrap p-3 text-end tabular-nums">{category.difference_cents === null ? "Unknown" : formatCadCents(category.difference_cents)}</td></tr>)}</tbody>
          </table></ScrollRegion>}
        {report.unallocated_plan_cents !== 0 && <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
          <Button variant="link" className="min-h-11 px-0" disabled={stale}
            onClick={() => store.openContributions({ category: "Unallocated" }, "Unallocated plan", report.unallocated_plan_cents)}>Unallocated plan remainder</Button>
          <p className="tabular-nums">{formatCadCents(report.unallocated_plan_cents)}</p></div>}
      </section>
      <section className="min-w-0 space-y-3" aria-labelledby="overview-merchants-title"><h2 id="overview-merchants-title" className="text-lg font-semibold">Which merchants contributed?</h2>
        {!report.top_merchants.length ? <p className="text-sm text-muted-foreground">No merchant contributions in this scope.</p> :
          <ScrollRegion label="Merchant contributions" reserve={32}><table className="w-full text-sm"><caption className="sr-only">Merchants and signed net contributions</caption>
            <thead className="sticky top-0 bg-background"><tr><th scope="col" className="p-3 text-start">Merchant / description</th><th scope="col" className="p-3 text-end">Net CAD</th><th scope="col" className="p-3 text-end">Records</th></tr></thead>
            <tbody>{report.top_merchants.map(merchant => <tr key={merchant.key} className="border-t"><th scope="row" className="max-w-80 break-words p-3 text-start [overflow-wrap:anywhere]">
              <Button className="h-auto min-h-11 whitespace-normal px-0 text-start" variant="link" disabled={stale} onClick={() => store.openContributions({ merchant: merchant.key }, merchant.merchant_name, merchant.total_cents)}>{merchant.merchant_name}</Button></th>
              <td className="whitespace-nowrap p-3 text-end tabular-nums">{formatCadCents(merchant.total_cents)}</td><td className="p-3 text-end">{merchant.transaction_count}</td></tr>)}</tbody>
          </table></ScrollRegion>}</section>
      <ContributionDetails />
      <UpcomingObligations month={report.scope.month} mode="today" />
      <BudgetComparison month={report.scope.month} basis={report.scope.basis} revision={report.snapshot_id} />
      <details className="text-sm"><summary className="min-h-11 py-3 font-medium">How spending is counted</summary>
        <div className="space-y-2 text-muted-foreground"><p>Net spending is in CAD, with refunds reducing expenses. Paired Personal transfers, investments, contributions and income are excluded; unpaired Transfers remain expenses or offsets.</p>
          <p>Actual uses attributed payment dates, with explicitly linked offsets assigned to their original expenses. Prorated replaces eligible annual charges and irregular group actuals with exact monthly allocations. Estimates and actual charges are never added together.</p></div>
      </details>
    </>}
  </div>
}
