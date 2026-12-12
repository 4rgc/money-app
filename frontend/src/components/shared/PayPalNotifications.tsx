import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { getPopoverPosition, getRenderedScale } from "@/components/shared/viewportGeometry"
import { createApiClient } from "@/lib/api/client"
import type { PayPalProblem } from "@/lib/api/ledger-client"
import { paypalProblemLabel } from "@/features/review/paypal-problem-label"
import { createCurrencyMatchingClient } from "@/lib/api/currency-matching-client"
import type { NativePurchase } from "@/lib/api/currency-matching"
import { filterLink, purchaseLink } from "@/features/review/matching/hash"
import { conditionHelp, formatDay, formatMinor } from "@/features/review/matching/model"

type Conditions = { matching: { total: number; items: NativePurchase[] }; category: { total: number; items: NativePurchase[] } }

/** One purchase waiting on several conditions, or already listed as a problem, counts once in the badge. */
function distinctPurchases(conditions: Conditions, problemGroups: string[]) {
  const seen = new Set<string>()
  for (const item of [...conditions.matching.items, ...conditions.category.items])
    if (!problemGroups.includes(item.group_id)) seen.add(`${item.group_id}:${item.event_key}`)
  const hidden = Math.max(0, conditions.matching.total - conditions.matching.items.length) +
    Math.max(0, conditions.category.total - conditions.category.items.length)
  return seen.size + hidden
}

export function PayPalNotifications() {
  const api = useMemo(() => createApiClient(), [])
  const purchases = useMemo(() => createCurrencyMatchingClient(), [])
  const [conditions, setConditions] = useState<Conditions | null>(null)
  const [conditionError, setConditionError] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const [open, setOpen] = useState(false)
  const [problems, setProblems] = useState<PayPalProblem[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const loadingRef = useRef(false)
  const queuedRefresh = useRef(false)

  const refresh = useCallback(async function refreshProblems(): Promise<void> {
    if (loadingRef.current) { queuedRefresh.current = true; return }
    loadingRef.current = true
    setLoading(true)
    setError("")
    try {
      const [result, matching, category] = await Promise.all([
        api.paypalProblems(),
        purchases.purchases("matching_needed", 0, null, 100).catch(() => null),
        purchases.purchases("review", 0, null, 100).catch(() => null),
      ])
      if (matching?.status === "ok" && category?.status === "ok") {
        setConditions({ matching: { total: matching.value.total, items: matching.value.items },
          category: { total: category.value.total, items: category.value.items } })
        setConditionError(false)
      } else setConditionError(true)
      if (result.status === "ok") {
        setProblems(result.value.problems)
        setLoaded(true)
      } else {
        setError("Processing problems could not be refreshed. Retry to check current state.")
      }
    } catch {
      setError("Processing problems could not be refreshed. Retry to check current state.")
    } finally {
      loadingRef.current = false
      setLoading(false)
      if (queuedRefresh.current) { queuedRefresh.current = false; void refreshProblems() }
    }
  }, [api, purchases])
  const positionPanel = useCallback(() => {
    const element = panel.current
    const anchor = trigger.current
    if (!open || !element || !anchor) return
    const visual = window.visualViewport
    const viewportLeft = visual?.offsetLeft ?? 0
    const viewportTop = visual?.offsetTop ?? 0
    const viewportWidth = visual?.width ?? window.innerWidth
    const viewportHeight = visual?.height ?? window.innerHeight
    const anchorRect = anchor.getBoundingClientRect()
    const position = getPopoverPosition({
      anchorRight: anchorRect.right,
      anchorBottom: anchorRect.bottom,
      viewportLeft,
      viewportTop,
      viewportWidth,
      viewportHeight,
      zoom: getRenderedScale(anchor),
    })
    element.style.width = `${position.width}px`
    element.style.left = `${position.left}px`
    element.style.right = "auto"
    element.style.top = `${position.top}px`
    element.style.maxHeight = `${position.maxHeight}px`
  }, [open])
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => { void refresh() })
    return () => window.cancelAnimationFrame(frame)
  }, [refresh])
  useLayoutEffect(() => {
    if (!open) return
    positionPanel()
    const resizeObserver = new ResizeObserver(positionPanel)
    if (panel.current) resizeObserver.observe(panel.current)
    if (trigger.current) resizeObserver.observe(trigger.current)
    const rootStyleObserver = new MutationObserver(positionPanel)
    rootStyleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] })
    const onViewportChange = () => positionPanel()
    window.addEventListener("resize", onViewportChange)
    window.addEventListener("scroll", onViewportChange, true)
    window.visualViewport?.addEventListener("resize", onViewportChange)
    window.visualViewport?.addEventListener("scroll", onViewportChange)
    return () => {
      resizeObserver.disconnect()
      rootStyleObserver.disconnect()
      window.removeEventListener("resize", onViewportChange)
      window.removeEventListener("scroll", onViewportChange, true)
      window.visualViewport?.removeEventListener("resize", onViewportChange)
      window.visualViewport?.removeEventListener("scroll", onViewportChange)
    }
  }, [open, positionPanel, problems, loading, loaded, error, conditions, conditionError])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (open && event.key === "Escape") {
        setOpen(false)
        trigger.current?.focus()
      }
    }
    const onFocus = () => void refresh()
    const onFinalized = () => void refresh()
    const onNavigation = () => void refresh()
    const onLedgerUpdate = () => void refresh()
    const onOpenRequested = () => {
      setOpen(true)
      void refresh()
    }
    document.addEventListener("keydown", onKeyDown)
    window.addEventListener("focus", onFocus)
    window.addEventListener("paypal-import-finalized", onFinalized)
    window.addEventListener("hashchange", onNavigation)
    window.addEventListener("ledger-transactions-updated", onLedgerUpdate)
    window.addEventListener("open-paypal-notifications", onOpenRequested)
    return () => {
      document.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("focus", onFocus)
      window.removeEventListener("paypal-import-finalized", onFinalized)
      window.removeEventListener("hashchange", onNavigation)
      window.removeEventListener("ledger-transactions-updated", onLedgerUpdate)
      window.removeEventListener("open-paypal-notifications", onOpenRequested)
    }
  }, [open, refresh])

  const actionable = problems.length + (conditions ? distinctPurchases(conditions, problems.map(problem => problem.id)) : 0)
  return <div className="relative">
    <Button ref={trigger} variant="outline" className="min-h-11 whitespace-normal"
      aria-expanded={open} aria-controls="paypal-problems-panel"
      onClick={() => {
        const next = !open
        setOpen(next)
        if (next) void refresh()
      }}>
      Notifications{error ? " (check failed)" : actionable > 0 ? ` (${actionable})` : ""}
    </Button>
    {open && <section ref={panel} id="paypal-problems-panel" aria-label="PayPal processing problems"
      className="fixed z-50 flex flex-col overflow-hidden rounded-md border bg-background p-4 shadow-lg">
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-semibold">PayPal processing problems</h2>
        <Button variant="outline" className="min-h-11" onClick={() => void refresh()} disabled={loading}>Refresh</Button>
      </div>
      {!loaded && loading && <p role="status" className="mt-3">Loading current problems…</p>}
      {loaded && loading && <p role="status" className="mt-3">Refreshing. The listed state may be out of date.</p>}
      {error && <div className="mt-3 space-y-2" role="alert">
        <p>{error}</p><Button variant="outline" className="min-h-11" onClick={() => void refresh()} disabled={loading}>Retry</Button>
      </div>}
      {loaded && !problems.length && !loading && !error && <p className="mt-3">No unresolved PayPal processing problems.</p>}
      {loaded && conditions && (conditions.matching.total > 0 || conditions.category.total > 0) && <section aria-label="PayPal purchases needing action" className="mt-3 min-w-0 space-y-2 border-t pt-3">
        <h3 className="font-medium">PayPal purchases</h3>
        {conditions.matching.total > 0 && <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium">Waiting for you to choose an account charge ({conditions.matching.total})</p>
          <ul className="space-y-1">{conditions.matching.items.slice(0, 5).map(item => <li key={`${item.group_id}:${item.event_key}`} className="min-w-0">
            <a className="inline-flex min-h-11 items-center break-words underline underline-offset-4" href={purchaseLink(`${item.group_id}:${item.event_key}`)}
              onClick={() => setOpen(false)}>Choose the charge for {item.description}, {formatMinor(item.currency, item.amount_minor)} on {formatDay(item.date)}</a></li>)}</ul>
          {conditions.matching.total > 5 && <a className="inline-flex min-h-11 items-center underline underline-offset-4" href={filterLink("matching_needed")}
            onClick={() => setOpen(false)}>See all {conditions.matching.total} in Review</a>}
        </div>}
        {conditions.category.total > 0 && <p className="text-sm"><a className="inline-flex min-h-11 items-center underline underline-offset-4" href={filterLink("review")}
          onClick={() => setOpen(false)}>{conditions.category.total} PayPal purchase{conditions.category.total === 1 ? " needs" : "s need"} a category</a></p>}
      </section>}
      {conditionError && <p role="alert" className="mt-3 text-sm">PayPal purchase conditions could not be refreshed. The counts above may be out of date. Refresh to retry.</p>}
      {problems.length > 0 && <ScrollRegion label="PayPal processing notifications" reserve={96} className="mt-3 min-h-0 flex-1 overscroll-contain">
        <ul className="space-y-2">
        {problems.map(problem => <li key={problem.id} className="rounded border p-3">
          <p className="font-medium">{problem.summary}</p>
          <p className="text-sm font-medium">{problem.condition === "cad_value_unavailable" ? "CAD value unavailable. The purchase itself is recognized." : paypalProblemLabel(problem.problem_kind)}</p>
          {problem.condition === "cad_value_unavailable"
            ? <p className="text-sm">{conditionHelp.cad_value_unavailable}</p>
            : problem.reason !== problem.summary && <p className="break-words text-sm">{problem.reason}</p>}
          <p className="break-words text-sm">{problem.account} · {problem.date}</p>
          <p className="text-sm">Source rows: {problem.source_rows.join(", ")}</p>
          <a className="mt-2 inline-flex min-h-11 items-center underline underline-offset-4"
            href={`#review?paypal-group=${encodeURIComponent(problem.id)}`}
            onClick={() => setOpen(false)}>Inspect retained group</a>
          {problem.condition === "cad_value_unavailable" && <a className="ml-4 mt-2 inline-flex min-h-11 items-center underline underline-offset-4"
            href={filterLink("cad_unavailable")} onClick={() => setOpen(false)}>See purchases without a CAD value</a>}
        </li>)}
        </ul>
      </ScrollRegion>}
      <p className="mt-3 text-sm text-muted-foreground">Opening a problem is read-only. It remains listed until its underlying processing state resolves.</p>
    </section>}
  </div>
}
