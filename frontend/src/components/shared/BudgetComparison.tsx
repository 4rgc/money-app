import { useEffect, useState } from "react"
import { createDashboardClient } from "@/lib/api/dashboard-client"
import type { Dashboard } from "@/lib/api/dashboard"
import { formatCadCents } from "@/lib/money/cad"
import { Button } from "@/components/ui/button"
import { ScrollRegion } from "@/components/shared/ScrollRegion"

export function BudgetComparison({ month, basis = "actual", revision = 0 }: {
  month: string; basis?: "actual" | "prorated"; revision?: number | string
}) {
  const [loaded, setLoaded] = useState<Dashboard | null>(null)
  const [settled, setSettled] = useState({ key: "", error: "" })
  const [retry, setRetry] = useState(0)
  const key = `${month}:${basis}:${revision}:${retry}`
  useEffect(() => {
    let active = true
    const load = async () => {
      const result = await createDashboardClient().dashboard({ month, basis, include_irregular: false })
      if (!active) return
      if (result.status === "ok" && (typeof revision !== "string" || result.value.snapshot_id === revision)) {
        setLoaded(result.value); setSettled({ key, error: "" })
      }
      else setSettled({ key, error: "Could not verify the regular-spending budget comparison." })
    }
    void load()
    return () => { active = false }
  }, [month, basis, key, revision])
  const loading = settled.key !== key
  const stale = loading || !!settled.error || loaded?.scope.month !== month || loaded?.scope.basis !== basis
  const observed = loaded?.trend.find(point => point.month === loaded.scope.month)?.total_cents != null
  return <section className="min-w-0 space-y-3 border-t pt-4" aria-labelledby="budget-comparison-title">
    <h2 id="budget-comparison-title" className="text-lg font-semibold">Budget compared with spending</h2>
    <p className="text-sm">Budget month {month} · Regular only · {basis === "actual" ? "Actual" : "Prorated"}. Variance is spending minus target: positive is over target, negative is under target.</p>
    <p className="text-sm text-muted-foreground">This compares saved targets, not unsaved drafts. Category budget is not cash available. Untargeted categories have no variance; estimates and targets are never added to spending.</p>
    {loading && <p role="status">Loading saved targets and comparable spending…</p>}
    {settled.error && <div className="space-y-2"><p role="alert">{settled.error}</p><Button variant="outline" onClick={() => setRetry(value => value + 1)}>Retry budget comparison</Button></div>}
    {loaded && <>{stale && <p className="text-sm font-medium">Stale comparison from {loaded.scope.month} · {loaded.scope.basis}, not verified for the requested scope.</p>}
      {!loaded.coverage.calendar_coverage_verified && <p role="note" className="text-sm text-muted-foreground">Observed comparison; calendar coverage is unverified and missing imports may change variance.
        {loaded.coverage.unreviewed_count > 0 && ` ${loaded.coverage.unreviewed_count} transactions need review.`}
        {loaded.coverage.omitted_count > 0 && ` ${loaded.coverage.omitted_count} source rows were skipped.`}
        {loaded.coverage.unknown_import_count > 0 && ` ${loaded.coverage.unknown_import_count} imports have unknown coverage.`}
        {loaded.coverage.paypal_unresolved_count > 0 && ` ${loaded.coverage.paypal_unresolved_count} PayPal groups need processing review.`}
        {loaded.coverage.paypal_overlap_count > 0 && ` ${loaded.coverage.paypal_overlap_count} PayPal conflicts may overlap spending.`}</p>}
      {!observed && <p className="text-sm">No spending evidence on this loaded basis. Spending and remaining budget are unknown, not verified zero.</p>}
      <ScrollRegion label="Saved category targets and regular spending" reserve={32}>
        <table className="w-full text-sm"><caption className="sr-only">Saved regular category targets and authoritative spending variance</caption>
          <thead className="sticky top-0 bg-background"><tr>{["Category", "Saved target (CAD)", `Regular ${loaded.scope.basis} spending (CAD)`, "Over / under target (CAD)"].map(label => <th key={label} scope="col" className="p-3 text-start">{label}</th>)}</tr></thead>
          <tbody>{loaded.categories.map(row => <tr key={row.category} className="border-t"><th scope="row" className="p-3 text-start">{row.category}</th>
            <td className="whitespace-nowrap p-3 tabular-nums">{row.target_cents === null ? "Untargeted" : formatCadCents(row.target_cents)}</td>
            <td className="whitespace-nowrap p-3 tabular-nums">{!observed || row.regular_total_cents === null ? "Unknown" : formatCadCents(row.regular_total_cents)}</td>
            <td className="whitespace-nowrap p-3 tabular-nums">{row.target_cents === null ? "Not applicable" : !observed || row.target_variance_cents === null ? "Unknown" : formatCadCents(row.target_variance_cents)}</td></tr>)}</tbody>
        </table>
      </ScrollRegion>
      {!loaded.categories.length && <p>No saved category targets or spending contributions in this loaded month.</p>}
    </>}
    <a href="#budgets" className="inline-flex min-h-11 items-center underline underline-offset-4">Edit monthly budgets</a>
  </section>
}
