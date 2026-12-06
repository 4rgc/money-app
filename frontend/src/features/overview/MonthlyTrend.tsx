import type { Dashboard } from "@/lib/api/dashboard"
import { formatCadCents } from "@/lib/money/cad"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { Button } from "@/components/ui/button"

export function MonthlyTrend({ report, category, onCategory, onMonth, disabled }: {
  report: Dashboard; category: string | null; onCategory: (category: string | null) => void
  onMonth: (month: string, cents: number) => void; disabled: boolean
}) {
  const series = category ? report.category_trends.find(series => series.category === category)?.months : report.trend
  const categoryLabel = category === "Unallocated" ? "Unallocated plan" : category
  const values = (series ?? []).flatMap(point => point.total_cents === null ? [] : [point.total_cents])
  const low = Math.min(0, ...values), high = Math.max(0, ...values), span = high - low || 1
  const y = (value: number) => 160 - (value - low) / span * 135
  return <section className="min-w-0 space-y-3" aria-labelledby="monthly-trend-title">
    <h2 id="monthly-trend-title" className="text-lg font-semibold">How has {categoryLabel ? `${categoryLabel} spending` : "spending"} changed by month?</h2>
    <div className="max-w-xs space-y-1"><label htmlFor="trend-category" className="text-sm font-medium">Trend category</label>
      <select id="trend-category" className="min-h-11 w-full rounded-md border bg-background px-3" value={category ?? ""} onChange={event => onCategory(event.target.value || null)}>
        <option value="">Total spending</option>
        {report.category_trends.map(series => <option key={series.category} value={series.category}>{series.category === "Unallocated" ? "Unallocated plan" : series.category}</option>)}
        {category && !report.category_trends.some(series => series.category === category) && <option value={category}>{category} (unavailable in this scope)</option>}
      </select></div>
    <p className="text-sm text-muted-foreground">Twelve months ending {report.scope.month}, on the same regularity and reporting basis. Gaps mean no observations, not verified zero spending.</p>
    {values.length > 0 && <svg viewBox="0 0 720 200" role="img" aria-labelledby="trend-svg-title trend-svg-description" className="h-auto w-full max-w-4xl text-primary">
      <title id="trend-svg-title">Observed monthly net spending through {report.scope.month}</title>
      <desc id="trend-svg-description">Signed monthly bars with a zero baseline. Exact amounts and coverage are listed in the table below.</desc>
      <line x1="20" x2="700" y1={y(0)} y2={y(0)} stroke="currentColor" strokeWidth="1" />
      {(series ?? []).map((point, index) => point.total_cents === null ? null :
        <g key={point.month}><rect x={26 + index * 56} y={Math.min(y(0), y(point.total_cents))}
          width="32" height={Math.max(1, Math.abs(y(point.total_cents) - y(0)))} fill="currentColor" />
          <text x={42 + index * 56} y="190" textAnchor="middle" fontSize="12" fill="currentColor">{point.month.slice(5)}</text></g>)}
    </svg>}
    {!series && <p>This category has no series in the loaded scope. Choose Total spending or another category.</p>}
    <details><summary className="min-h-11 rounded-sm py-3 font-medium">Monthly amounts and coverage</summary>
      <ScrollRegion label="Monthly spending data" reserve={24}>
        <table className="w-full text-sm"><caption className="sr-only">Monthly signed net spending and observation coverage</caption>
          <thead className="sticky top-0 bg-background"><tr><th scope="col" className="p-2 text-start">Month</th><th scope="col" className="p-2 text-end">Net spending (CAD)</th><th scope="col" className="p-2 text-start">Coverage</th></tr></thead>
          <tbody>{(series ?? []).map(point => <tr key={point.month} className="border-t">
            <th scope="row" className="p-2 text-start">{point.total_cents === null ? point.month :
              <Button variant="link" className="min-h-11 px-0" disabled={disabled} aria-label={`Inspect ${category ?? "total spending"}, ${point.month}, ${formatCadCents(point.total_cents)}`}
                onClick={() => onMonth(point.month, point.total_cents!)}>{point.month}</Button>}</th>
            <td className="p-2 text-end tabular-nums">{point.total_cents === null ? "Unknown" : formatCadCents(point.total_cents)}</td>
            <td className="p-2">{point.total_cents === null ? "No observations" : "Observed, calendar coverage unverified"}</td></tr>)}</tbody>
        </table>
      </ScrollRegion>
    </details>
  </section>
}
