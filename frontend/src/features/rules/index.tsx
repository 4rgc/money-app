import { useEffect, useRef, useSyncExternalStore } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { RuleInspection } from "./RuleInspection"
import { RuleSelect } from "./RuleSelect"
import { useRules } from "./use-rules"
import { searchRules } from "./search"
import { TypeRules } from "./TypeRules"
import { RuleDeletionStatus } from "./RuleDeletionStatus"
import { ledgerWriteBusy, subscribeLedgerWrite } from "@/lib/state/ledger-write-lock"

export function RulesScreen() {
  const { state, session, workspace } = useRules()
  const rule = workspace?.rules.find(rule => rule.id === workspace.selected)
  const visibleRules = workspace ? searchRules(workspace.rules, workspace.search) : []
  const searchInput = useRef<HTMLInputElement>(null)
  const pending = state.write?.status === "pending"
  const busy = useSyncExternalStore(subscribeLedgerWrite, ledgerWriteBusy)
  const locked = !!state.write || busy
  const stale = state.stale || state.loading
  const wasPending = useRef(false)
  useEffect(() => {
    const updated = (event: Event) => {
      void session.load().then(() => {
        if ((event as CustomEvent).detail?.rule_kind === "category")
          (searchInput.current ?? document.getElementById("category-rules-heading"))?.focus()
      })
    }
    window.addEventListener("rules-lifecycle-updated", updated)
    return () => window.removeEventListener("rules-lifecycle-updated", updated)
  }, [session])
  useEffect(() => {
    if (wasPending.current && !pending) {
      const target = document.getElementById(`saved-rule-${workspace?.selected}`) ?? searchInput.current
      target?.focus()
    }
    wasPending.current = pending
  }, [pending, workspace?.selected])
  return (
    <div className="@container min-w-0 space-y-6">
      <header className="space-y-2">
        <h2 id="category-rules-heading" tabIndex={-1} className="text-lg font-semibold focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground">Saved category rules</h2>
        <p className="max-w-2xl text-sm text-muted-foreground">Inspect confirmed categorization rules. Change one thing at a time, review its impact, then explicitly apply it. Manual decisions stay protected.</p>
      </header>
      <RuleDeletionStatus />
      <div className="flex min-w-0 flex-wrap items-end gap-4">
        <RuleSelect label="Rule source" value={state.source} disabled={pending}
          options={[{ value: "ledger", label: "Ledger" }, { value: "samples", label: "Prepared samples" }]}
          onChange={value => session.setSource(value === "samples" ? "samples" : "ledger")} />
        <Button variant="outline" disabled={state.loading || pending} onClick={() => void session.load()}>Reload rules</Button>
      </div>
      <p className="text-sm text-muted-foreground">{state.source === "samples"
        ? "Prepared sample rules affect only this sample source. They never change ledger transactions or create ledger category rules."
        : "Ledger rules apply only within their confirmed matching and account scope."}</p>
      {state.write && <Alert>
        <AlertTitle>{pending ? "Applying change…" : "Write outcome uncertain"}</AlertTitle>
        <AlertDescription className="space-y-3">
          <p>{pending ? "The submitted editor is frozen until the local server responds. Do not submit again."
            : `A ${state.write.source === "samples" ? "prepared sample" : "ledger"} rule change remains locked. It will never be retried automatically. Reload saved state to verify a newer revision, even if the list is empty.`}</p>
          {state.recoveryMessage && <p>{state.recoveryMessage}</p>}
          {!pending && <Button variant="outline" disabled={state.recovering} onClick={() => void session.recover()}>Reload saved state</Button>}
        </AlertDescription>
      </Alert>}
      {!state.write && state.recoveryMessage && <Alert>
        <AlertTitle>Recovered operation status</AlertTitle>
        <AlertDescription><p>{state.recoveryMessage}</p></AlertDescription>
      </Alert>}
      {state.message && <Alert>
        <AlertTitle>{state.stale ? "Rules unavailable or stale" : "Rule status"}</AlertTitle>
        <AlertDescription><p className="wrap-anywhere">{state.message}</p></AlertDescription>
      </Alert>}
      {state.loading && <p role="status" className="text-sm">Loading saved rules…</p>}
      {state.stale && workspace && <p className="text-sm font-medium">Previously loaded {state.source === "samples" ? "sample" : "ledger"} rules are stale. Reload before editing.</p>}
      {workspace && !workspace.rules.length && !state.loading && <section className="space-y-2 rounded-lg border p-6">
        <h2 className="font-semibold">No saved rules</h2>
        <p className="text-sm text-muted-foreground">Confirm a categorization in Review with reuse enabled to create a rule for this source. Reload rules after confirming.</p>
      </section>}
      {!!workspace?.rules.length && <div className="grid min-w-0 items-start gap-6 @min-[52rem]:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <section aria-label="Saved rules" className="min-w-0 space-y-3">
          <div className="space-y-2">
            <Label htmlFor="rule-search">Search rules</Label>
            <Input ref={searchInput} id="rule-search" type="search" value={workspace.search}
              disabled={pending} aria-describedby="rule-search-help"
              className="min-h-11 outline-foreground border-foreground/60 dark:border-foreground/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:ring-0"
              onChange={event => session.setSearch(event.target.value)} />
            <p id="rule-search-help" className="text-sm text-muted-foreground">Search names, descriptions, categories or accounts. All words must match.</p>
            {workspace.search && <Button variant="outline" disabled={pending}
              className="min-h-11 outline-foreground border-foreground/60 dark:border-foreground/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:ring-0"
              onClick={() => { session.setSearch(""); searchInput.current?.focus() }}>Clear search</Button>}
          </div>
          <h2 className="text-sm font-semibold" aria-live="polite">{workspace.search.trim()
            ? `${visibleRules.length} of ${workspace.rules.length} saved rules`
            : `${workspace.rules.length} saved rules`}</h2>
          {!visibleRules.length && <p className="text-sm">No matching rules. Try another search or clear it.</p>}
          {rule && !visibleRules.some(item => item.id === rule.id) &&
            <p className="text-sm text-muted-foreground">The selected rule is outside these results. Its details and unsaved changes remain open.</p>}
          <ScrollRegion label="Saved rule results" reserve={32}>
            <ul className="space-y-2">
            {visibleRules.map(item => <li key={item.id} className="min-w-0">
              <Button variant={item.id === workspace.selected ? "secondary" : "outline"}
                id={`saved-rule-${item.id}`}
                className="h-auto w-full min-w-0 flex-col items-start gap-2 whitespace-normal p-3 text-start"
                aria-pressed={item.id === workspace.selected} disabled={pending}
                onClick={() => session.select(item.id)}>
                <span className="w-full wrap-anywhere font-medium">{item.core}</span>
                <span className="flex flex-wrap gap-2"><Badge variant="secondary">{item.category}</Badge><span className="text-xs text-muted-foreground">{item.active ? "Active" : "Paused"} · {item.match_scope === "branches" ? "Branches" : "Exact"}</span></span>
                {workspace.drafts[item.id] && <span className="text-xs">Unsaved change</span>}
              </Button>
            </li>)}
            </ul>
          </ScrollRegion>
        </section>
        {rule && <RuleInspection rule={rule} draft={workspace.drafts[rule.id]} session={session}
          locked={locked} stale={stale} previewing={state.previewing} />}
      </div>}
      {state.source === "ledger" && <TypeRules search={workspace?.search ?? ""} />}
    </div>
  )
}
