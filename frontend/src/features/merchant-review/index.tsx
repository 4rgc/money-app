import { useContext, useEffect, useState, useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { MerchantReviewContext } from "./session-context"
import { GroupEditor, selectClass } from "./GroupEditor"

export { MerchantReviewSessionProvider } from "./session"

export function MerchantReviewScreen() {
  const session = useContext(MerchantReviewContext)
  if (!session) throw new Error("MerchantReviewSessionProvider must wrap the application routes.")
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const [exporting, setExporting] = useState(false)
  const [exportMessage, setExportMessage] = useState("")
  useEffect(() => { void session.load() }, [session])
  const locked = !!state.write
  async function download() {
    if (!session || exporting) return
    setExporting(true)
    const result = await session.export()
    if (result.status === "ok") {
      const url = URL.createObjectURL(new Blob([result.value.csv], { type: "text/csv;charset=utf-8" }))
      const link = document.createElement("a")
      link.href = url
      link.download = "confirmed-merchant-labels.csv"
      link.click()
      // Keep the object URL alive until the browser has accepted the download.
      globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setExportMessage("Downloaded current labels. Only explicitly confirmed identities are gold; pending and uncertain remain pending. This is not a complete workspace backup.")
    } else setExportMessage("Could not download labels. Retry the local export.")
    setExporting(false)
  }
  return <div className="min-w-0 space-y-5">
    <p className="max-w-3xl text-sm text-muted-foreground">Optional developer diagnostic for local merchant matching quality, not a budgeting or categorization task. Identity is not category. Prepared evidence is immutable; decisions use a separate local review workspace.</p>
    {state.message && <div role={state.write?.status === "uncertain" ? "alert" : "status"} className="rounded-lg border bg-muted p-3 text-sm">{state.message}</div>}
    {state.write?.status === "uncertain" && <Button variant="outline" disabled={state.recovering} onClick={() => void session.recover()}>
      {state.recovering ? "Checking current state…" : "Reload actual current state"}
    </Button>}
    {!state.info && !state.loading && <Button onClick={() => void session.load()}>Retry setup</Button>}
    {state.loading && <p role="status">Loading merchant review…</p>}
    {state.info && !state.info.setup.configured && <section className="space-y-2 rounded-xl border p-4">
      <h2 className="font-semibold">Merchant review is not configured</h2>
      <p className="text-sm">Start the local server with private prepared labels and a separate review workspace using <code>--review-labels</code> and <code>--review-db</code>. An optional <code>--merchant-index</code> enables suggestions. No financial data is uploaded.</p>
    </section>}
    {state.info?.setup.configured && <>
      {!state.info.index_status.available && <p role="status" className="rounded-lg border p-3 text-sm">Merchant index unavailable. You can still save known names unlinked or mark uncertain.</p>}
      <p className="text-sm">{state.total} matching group(s) · {Object.values(state.info.evidence_counts ?? {}).reduce((a, b) => a + b, 0)} evidence rows overall · {state.info.known_unlinked?.groups ?? 0} known unlinked groups</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid min-w-0 gap-1 text-sm">Status
          <select aria-label="Status" className={selectClass} value={state.status} disabled={locked}
            onChange={event => session.filter(event.target.value, state.country)}>
            {["pending", "uncertain", "confirmed", "all"].map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-sm">Country
          <select aria-label="Country" className={selectClass} value={state.country} disabled={locked}
            onChange={event => session.filter(state.status, event.target.value)}>
            <option value="">All countries</option><option value="CA">Canada</option><option value="JP">Japan</option>
          </select>
        </label>
        <Button variant="outline" disabled={locked || state.loading} onClick={() => void session.load()}>Refresh groups</Button>
      </div>
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)]">
        <section aria-label="Merchant evidence groups" className="min-w-0 space-y-2">
          <ScrollRegion label="Merchant evidence group list" reserve={80} className="space-y-2">
          <nav aria-label="Merchant evidence groups" className="min-w-0 space-y-2">
          {state.groups.map(group => <button key={group.id} disabled={locked || state.loading}
            onClick={() => session.select(group.id)} aria-current={state.selected === group.id ? "true" : undefined}
            className="w-full rounded-lg border p-3 text-left text-sm break-words [overflow-wrap:anywhere] hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 aria-[current=true]:border-primary aria-[current=true]:bg-accent">
            <span className="block font-medium">{group.description}</span>
            <span className="block text-muted-foreground">{group.country} · {group.status} · {group.occurrences} rows</span>
          </button>)}
          {!state.loading && !state.groups.length && <p>No matching groups. Change the filters or refresh.</p>}
          </nav>
          </ScrollRegion>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={locked || state.loading || state.offset === 0}
              onClick={() => session.filter(state.status, state.country, Math.max(0, state.offset - 20))}>Previous</Button>
            <Button variant="outline" disabled={locked || state.loading || state.offset + 20 >= state.total}
              onClick={() => session.filter(state.status, state.country, state.offset + 20)}>Next</Button>
          </div>
          {state.total > 0 && <p className="text-sm text-muted-foreground">Groups {state.offset + 1}–{Math.min(state.offset + 20, state.total)} of {state.total}</p>}
        </section>
        <GroupEditor state={state} session={session} />
      </div>
      <section className="space-y-2 border-t pt-4">
        <Button variant="outline" className="h-auto min-h-10 whitespace-normal" disabled={exporting || locked}
          onClick={() => void download()}>Download confirmed labels CSV</Button>
        <p className="text-sm text-muted-foreground">Local evaluation export of current labels only. Unlinked names and provenance may be omitted; not a complete workspace backup. Back up the workspace together with its unchanged prepared source.</p>
        {exportMessage && <p role="status" className="text-sm">{exportMessage}</p>}
      </section>
    </>}
  </div>
}
