import { useEffect, useMemo, useSyncExternalStore } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { transactionKinds } from "@/lib/api/ledger"
import type { TransactionTypeRuleKind } from "@/lib/api/categorization"
import { typeRulesStore } from "./type-rules-store"
import { RuleLifecyclePanel } from "./RuleLifecyclePanel"
import { ledgerWriteBusy, subscribeLedgerWrite } from "@/lib/state/ledger-write-lock"

const labels: Record<TransactionTypeRuleKind, string> = {
  unreviewed: "Unreviewed", expense: "Expense", income: "Income", transfer: "Transfer", paypal_transfer: "PayPal transfer",
  investment: "Investment trade", contribution: "Contribution",
}

export function TypeRules({ search }: { search: string }) {
  const state = useSyncExternalStore(typeRulesStore.subscribe, typeRulesStore.getSnapshot)
  const busy = useSyncExternalStore(subscribeLedgerWrite, ledgerWriteBusy)
  useEffect(() => { void typeRulesStore.load() }, [])
  useEffect(() => {
    const updated = (event: Event) => {
      void typeRulesStore.load().then(() => {
        if ((event as CustomEvent).detail?.rule_kind === "type") document.getElementById("type-rules-heading")?.focus()
      })
    }
    window.addEventListener("rules-lifecycle-updated", updated)
    return () => window.removeEventListener("rules-lifecycle-updated", updated)
  }, [])
  const visible = useMemo(() => {
    const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase()
    const words = normalize(search).trim().split(/\s+/).filter(Boolean)
    return state.rules.filter(rule => {
      const evidence = normalize(`${rule.description} ${labels[rule.kind]} ${rule.account_scope} ${rule.institution_scope}`)
      return words.every(word => evidence.includes(word))
    })
  }, [search, state.rules])
  const selected = state.rules.find(rule => rule.id === state.selected)
  const draft = selected ? state.drafts[selected.id] : undefined
  return <section aria-labelledby="type-rules-heading" className="min-w-0 space-y-4 border-t pt-5">
    <header className="space-y-1">
      <h2 id="type-rules-heading" tabIndex={-1} className="text-lg font-semibold focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground">Saved transaction type rules</h2>
      <p className="text-sm text-muted-foreground">These confirmed rules can reuse a transaction type, including PayPal transfer, within the saved account and matching scope. PayPal transfer is a movement, not a spending category. Review a preview before changing one.</p>
    </header>
    {state.error && <Alert role={state.write?.status === "uncertain" ? "alert" : "status"}>
      <AlertTitle>{state.write?.status === "uncertain" ? "Type rule outcome unknown" : "Type rule status"}</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-3">
        <span>{state.error}</span>
        {state.write?.status === "uncertain"
          ? <Button variant="outline" className="min-h-11" onClick={() => void typeRulesStore.recover()}>Reload saved type rules</Button>
          : <Button variant="outline" className="min-h-11" disabled={state.loading || state.write?.status === "pending"} onClick={() => void typeRulesStore.load()}>Reload type rules</Button>}
      </AlertDescription>
    </Alert>}
    {state.message && <p role="status" className="text-sm">{state.message}</p>}
    {state.loading && <p role="status">Loading saved transaction type rules…</p>}
    {!state.loading && !state.error && !state.rules.length && <p>No saved transaction type rules. Confirm a type in Review with reuse enabled to add one.</p>}
    {state.rules.length > 0 && <>
      {search.trim() && <p aria-live="polite" className="text-sm">{visible.length} of {state.rules.length} saved type rules match this search.</p>}
      {!visible.length && <p>No saved transaction type rules match the current search.</p>}
      <ScrollRegion label="Saved transaction type rule results" reserve={36}>
        <ul className="space-y-2">
          {visible.map(rule => <li key={rule.id}>
            <Button variant={rule.id === state.selected ? "secondary" : "outline"} aria-pressed={rule.id === state.selected}
              className="h-auto min-h-11 w-full flex-col items-start whitespace-normal p-3 text-start"
              disabled={!!state.write} onClick={() => typeRulesStore.select(rule.id)}>
              <span className="break-words">{rule.description}</span>
              <span className="text-sm">{labels[rule.kind]} · {rule.active ? "Active" : "Paused"}</span>
            </Button>
          </li>)}
        </ul>
      </ScrollRegion>
      {selected && <section aria-label="Transaction type rule details" className="min-w-0 space-y-4 rounded-lg border p-4">
        <h3 className="break-words font-semibold">{selected.description}</h3>
        <dl className="grid min-w-0 gap-2 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">Saved type</dt><dd>{labels[selected.kind]}</dd></div>
          <div><dt className="text-muted-foreground">Status</dt><dd>{selected.active ? "Active" : "Paused"}</dd></div>
          <div><dt className="text-muted-foreground">Account</dt><dd className="break-words">{selected.account_scope || "Any account"}</dd></div>
          <div><dt className="text-muted-foreground">Institution</dt><dd className="break-words">{selected.institution_scope || "Any institution"}</dd></div>
          <div><dt className="text-muted-foreground">Source type</dt><dd>{selected.source_type_scope || "Any source type"}</dd></div>
          <div><dt className="text-muted-foreground">Matching</dt><dd>{selected.match_scope === "branches" ? "Explicit whole-token branches" : "Exact"}</dd></div>
          <div><dt className="text-muted-foreground">Country scope</dt><dd>{selected.country_scope || "Any country"}</dd></div>
          <div><dt className="text-muted-foreground">Direction</dt><dd>{selected.direction_scope || "Any direction"}</dd></div>
        </dl>
        <fieldset disabled={busy} className="min-w-0 space-y-3">
        <legend className="sr-only">Correct transaction type rule</legend>
        {!draft && <div className="flex flex-wrap gap-2">
          <Button className="min-h-11" disabled={!!state.write || !selected.active}
            onClick={() => typeRulesStore.edit({ action: "update_type", kind: selected.kind })}>Change saved type</Button>
          <Button variant="outline" className="min-h-11" disabled={!!state.write || !selected.active}
            onClick={() => typeRulesStore.edit({ action: "disable" })}>Disable rule</Button>
        </div>}
        </fieldset>
        <RuleLifecyclePanel kind="type" source="ledger" id={selected.id} revision={selected.revision}
          name={selected.description} stale={state.loading || !!state.error} />
        {draft && <div className="space-y-3">
          {draft.action === "update_type" && <label className="flex max-w-md flex-col gap-1 text-sm">
            Transaction type for matching records
            <select className="min-h-11 rounded-md border bg-background px-3" value={draft.kind}
              disabled={!!state.write} onChange={event => typeRulesStore.edit({ action: "update_type", kind: event.target.value as TransactionTypeRuleKind })}>
              {transactionKinds.filter(kind => kind !== "unreviewed").map(kind => <option key={kind} value={kind}>{labels[kind]}</option>)}
            </select>
          </label>}
          {draft.preview && <p className="text-sm">Preview: {draft.preview.impacts.pending} pending, {draft.preview.impacts.derived} derived, {draft.preview.impacts.protected} protected decisions.</p>}
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11" disabled={!!state.write || (draft.action === "disable" && !selected.active)}
              onClick={() => void typeRulesStore.preview()}>Preview type rule change</Button>
            <Button className="min-h-11" disabled={!!state.write || !draft.preview}
              onClick={() => void typeRulesStore.apply()}>Apply previewed type rule change</Button>
            <Button variant="outline" className="min-h-11" disabled={!!state.write} onClick={() => typeRulesStore.edit(null)}>Cancel draft</Button>
          </div>
        </div>}
      </section>}
    </>}
  </section>
}
