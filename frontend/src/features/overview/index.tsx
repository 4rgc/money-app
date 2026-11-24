import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { formatCadCents } from "@/lib/money/cad"
import { describeScope, useOverviewReport } from "./useOverviewReport"

export function OverviewScreen() {
  const { scope, setScope, loaded, loading, error, stale, retry } = useOverviewReport()
  const summary = loaded?.summary
  const incomplete = summary && (
    summary.unreviewed_count > 0 || summary.category_review_count > 0 ||
    summary.omitted_count > 0 || summary.unknown_import_count > 0
  )

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-4xl flex-col gap-6">
      <header className="space-y-1">
        <p className="text-sm text-muted-foreground">Actual expenses in CAD, by payment date. Transfers, trades, contributions and income are excluded.</p>
      </header>

      <section aria-label="Report filters" className="flex min-w-0 flex-wrap items-end gap-4">
        <Field className="min-w-0 max-w-56">
          <FieldLabel htmlFor="overview-month">Month</FieldLabel>
          <Input id="overview-month" type="month" value={scope.month}
            aria-describedby="overview-month-help"
            onChange={(event) => setScope({ ...scope, month: event.target.value })} />
          <FieldDescription id="overview-month-help">Leave blank for all dates.</FieldDescription>
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setScope({ ...scope, month: "" })}>All dates</Button>
          <Button variant="outline" aria-pressed={!scope.all}
            onClick={() => setScope({ ...scope, all: false })}>Regular only</Button>
          <Button variant="outline" aria-pressed={scope.all}
            onClick={() => setScope({ ...scope, all: true })}>All spending</Button>
          <Button variant="outline" disabled={loading} onClick={retry}>Refresh report</Button>
        </div>
      </section>

      <p className="text-sm text-muted-foreground" data-testid="overview-requested-scope">
        Requested: {describeScope(scope)}
      </p>
      <div role="status" className="text-sm" aria-live="polite">
        {loading ? `Loading ${describeScope(scope)}…` : !error ? "Report loaded." : null}
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Could not refresh the report</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>{error} Requested: {describeScope(scope)}. {loaded ? "The last loaded report below is stale." : "No report has been loaded."}</p>
            <Button variant="outline" onClick={retry}>Retry current filters</Button>
          </AlertDescription>
        </Alert>
      )}

      {loaded && summary && (
        <section aria-labelledby="overview-report-title" className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="overview-report-title" className="text-lg font-semibold">Actual spending</h2>
            {stale && <Badge variant="outline">Stale report</Badge>}
            {incomplete && <Badge variant="outline">Incomplete report</Badge>}
          </div>
          <p data-testid="overview-loaded-scope" className="text-sm text-muted-foreground">
            {stale ? "Last loaded" : "Loaded"}: {describeScope(loaded.scope)}{stale ? " — not current results." : "."}
          </p>
          {incomplete && (
            <Alert className="bg-muted" role="note">
              <AlertTitle>Incomplete report · review and coverage</AlertTitle>
              <AlertDescription className="space-y-2">
                <ul className="list-inside list-disc">
                  {summary.unreviewed_count > 0 && <li>{summary.unreviewed_count} transactions need review (including uncategorized expenses).</li>}
                  {summary.category_review_count > 0 && <li>{summary.category_review_count} uncategorized expenses need a category. Expenses matching the spending filter remain in the total under Uncategorized.</li>}
                  {summary.omitted_count > 0 && <li>{summary.omitted_count} source rows were skipped for this period; their amounts are not included.</li>}
                  {summary.unknown_import_count > 0 && <li>Coverage is unknown for {summary.unknown_import_count} older imports.</li>}
                </ul>
                <a href="#transaction-review" className="inline-block rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
                  Review unreviewed transactions
                </a>
              </AlertDescription>
            </Alert>
          )}
          <div className="border-y py-4">
            <p className="text-sm text-muted-foreground">Total actual expenses · CAD</p>
            <p data-testid="overview-total" className="break-all text-3xl font-semibold tabular-nums">{formatCadCents(summary.total_cents)}</p>
          </div>
          <section aria-labelledby="overview-categories-title" className="min-w-0">
            <h3 id="overview-categories-title" className="mb-2 font-medium">By category</h3>
            {Object.keys(summary.categories).length === 0 ? (
              <p className="text-sm text-muted-foreground">No expenses in this loaded scope. Try another month or All spending. Coverage warnings above still apply.</p>
            ) : (
              <ScrollRegion label="Spending by category" reserve={32}><dl className="divide-y">
                {Object.entries(summary.categories).sort(([a], [b]) => a.localeCompare(b)).map(([category, cents]) => (
                  <div key={category} className="flex min-w-0 flex-wrap justify-between gap-x-4 gap-y-1 py-2">
                    <dt className="min-w-0 flex-1 basis-32 break-words [overflow-wrap:anywhere]">{category}</dt>
                    <dd className="max-w-full break-all text-right tabular-nums">{formatCadCents(cents)}</dd>
                  </div>
                ))}
              </dl></ScrollRegion>
            )}
          </section>
        </section>
      )}
    </div>
  )
}
