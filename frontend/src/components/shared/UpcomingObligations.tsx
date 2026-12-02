import { useEffect, useState } from "react"
import { createRecurringClient } from "@/lib/api/recurring-client"
import type { RecurringSnapshot } from "@/lib/api/recurring"
import { formatCadCents } from "@/lib/money/cad"
import { Button } from "@/components/ui/button"
import { calendarDate, calendarMonth } from "@/lib/planning/calendar"

export function UpcomingObligations({ month, mode = "month" }: { month: string; mode?: "month" | "today" }) {
  const fromDate = mode === "today" ? calendarDate() : null
  const startMonth = mode === "today" ? calendarMonth() : month
  const horizon = mode === "today" ? 3 : 1
  const key = `${startMonth}:${horizon}:${fromDate ?? ""}`
  const [loaded, setLoaded] = useState<RecurringSnapshot | null>(null)
  const [settled, setSettled] = useState({ key: "", error: "" })
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let active = true
    const load = async () => {
      const result = await createRecurringClient().recurring(startMonth, { horizon,
        ...(fromDate ? { fromDate } : {}), upcomingOffset: 0, upcomingLimit: 5 })
      if (!active) return
      if (result.status === "ok") { setLoaded(result.value); setSettled({ key, error: "" }) }
      else setSettled({ key, error: "Could not load confirmed obligations for this forecast window." })
    }
    void load()
    return () => { active = false }
  }, [startMonth, horizon, fromDate, key, revision])
  const loading = settled.key !== key, stale = loading || !!settled.error || loaded?.month !== startMonth || loaded?.horizon_months !== horizon
  const rows = [...(loaded?.upcoming_estimates ?? [])].filter(row => fromDate === null || row.date >= fromDate)
    .sort((a, b) => a.date.localeCompare(b.date) || a.obligation_id - b.obligation_id).slice(0, 5)
  return <section className="min-w-0 space-y-3 border-t pt-4" aria-labelledby="upcoming-title">
    <h2 id="upcoming-title" className="text-lg font-semibold">{mode === "today" ? "Upcoming bills and subscriptions" : `Bills and subscriptions in ${month}`}</h2>
    <p className="text-sm text-muted-foreground">{mode === "today" ? `Nearest five from ${fromDate}${loaded?.upcoming_scope ? ` through ${loaded.upcoming_scope.to_date}` : ", across three calendar months"}. This forecast is separate from the selected spending period. ` : `Selected budget month ${month}. `}
      Confirmed obligations only; estimates are not additional spending or category targets.</p>
    <p role="status" className="text-sm">{loading ? "Loading confirmed obligations…" : ""}</p>
    {settled.error && <div className="space-y-2"><p>{settled.error}</p><Button variant="outline" onClick={() => setRevision(value => value + 1)}>Retry obligations</Button></div>}
    {loaded && <>{stale && <p className="text-sm">Stale obligations from {loaded.month}, not verified for the requested month.</p>}
      {!rows.length ? <p className="text-sm">No confirmed obligations in this loaded forecast window.</p> :
        <ul className="divide-y">{rows.map(row => <li key={`${row.obligation_id}:${row.date}`} className="flex flex-wrap items-start justify-between gap-3 py-3">
          <div className="min-w-0 break-words"><a href="#recurring" className="inline-flex min-h-11 items-center underline underline-offset-4">{row.name}</a>
            <p className="text-xs text-muted-foreground">{row.date} · {row.status === "actual" ? "Actual matched" : "Estimate · coverage unknown"}</p></div>
          <p className="py-3 tabular-nums">{formatCadCents(row.amount_cents)}</p></li>)}</ul>}
    </>}
    <a href="#recurring" className="inline-flex min-h-11 items-center underline underline-offset-4">Open all recurring payments</a>
  </section>
}
