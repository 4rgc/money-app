import { useEffect, useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { purchaseKey, type PurchaseFilter } from "@/lib/api/currency-matching"
import { ledgerWriteBusy, subscribeLedgerWrite } from "@/lib/state/ledger-write-lock"
import { PurchaseMatching } from "./PurchaseMatching"
import { currencyMatchStore as store, purchasesPerPage } from "./store"
import { conditionLabel, formatDay, formatMinor } from "./model"
import { purchaseLink, requestedFilter, requestedPurchase } from "./hash"

const focus = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:ring-0"
const button = `min-h-11 h-auto whitespace-normal border-foreground/60 ${focus}`
const filters: { value: PurchaseFilter; label: string }[] = [
  { value: "matching_needed", label: "Needs a charge chosen" },
  { value: "review", label: "Needs a category" },
  { value: "cad_unavailable", label: "CAD value unavailable" },
  { value: "all", label: "All PayPal purchases" },
]
const emptyText: Record<PurchaseFilter, string> = {
  matching_needed: "No PayPal purchase is waiting for an account charge. Purchases that match automatically, or that are already matched, do not appear here.",
  review: "No PayPal purchase without a CAD transaction is waiting for a category.",
  cad_unavailable: "Every recognized PayPal purchase has a CAD value.",
  all: "No foreign-currency PayPal purchase has been imported yet.",
}

export function PurchaseQueue() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const busy = useSyncExternalStore(subscribeLedgerWrite, ledgerWriteBusy)
  useEffect(() => {
    const apply = () => {
      const key = requestedPurchase(), filter = requestedFilter(), snapshot = store.getSnapshot()
      void store.loadList(filter ?? snapshot.list.filter, filter && filter !== snapshot.list.filter ? 0 : snapshot.list.offset)
      const target = key ?? snapshot.current
      if (target) void store.open(target)
    }
    apply()
    window.addEventListener("hashchange", apply)
    return () => window.removeEventListener("hashchange", apply)
  }, [])
  const { list, current } = state
  const page = list.page
  const first = page && page.items.length ? page.offset + 1 : 0, last = page ? page.offset + page.items.length : 0
  return <div className="min-w-0 space-y-4">
    <p className="max-w-3xl text-sm">PayPal purchases in a foreign currency that need something from you. Opening a purchase reads your current imports and works out its charges again; nothing is saved until you preview and confirm.</p>
    <div role="group" aria-label="Purchase conditions" className="flex flex-wrap gap-2">
      {filters.map(entry => <Button key={entry.value} variant={list.filter === entry.value ? "secondary" : "outline"} className={button}
        aria-pressed={list.filter === entry.value} onClick={() => void store.loadList(entry.value, 0)}>{entry.label}</Button>)}
    </div>
    {list.filter === "cad_unavailable" && <p className="max-w-3xl text-sm">These purchases are recognized but have no CAD amount. Reports leave them out and say their coverage is incomplete. They are different from purchases waiting for a charge: matching a CAD charge supplies the amount, matching a charge in the purchase's own currency does not.</p>}
    {list.loading && <p role="status">Loading PayPal purchases…</p>}
    {list.error && <div role="alert" className="space-y-2"><p>{list.error}</p>
      <Button variant="outline" className={button} onClick={() => void store.loadList()}>Retry</Button></div>}
    {page && <>
      <h3 className="font-semibold">{filters.find(entry => entry.value === list.filter)?.label} ({page.total})</h3>
      {page.items.length === 0 && !list.loading && <p>{emptyText[list.filter]}</p>}
      {page.items.length > 0 && <ScrollRegion label="PayPal purchases" reserve={140}>
        <ul className="space-y-3">{page.items.map(item => {
          const key = purchaseKey(item.group_id, item.event_key), open = current === key
          return <li key={key} className="min-w-0 space-y-2 border-b pb-3">
            <p className="wrap-anywhere font-medium">{item.description}</p>
            <p className="wrap-anywhere text-sm">{formatMinor(item.currency, item.amount_minor)} on {formatDay(item.date)} in {item.account_name}</p>
            <p className="text-sm">{item.conditions.length ? item.conditions.map(conditionLabel).join(". ") + "." : "Nothing open."}</p>
            <Button variant="outline" className={button} aria-pressed={open} disabled={busy && !open}
              aria-label={`${open ? "Reviewing" : "Review"} ${item.description}, ${formatMinor(item.currency, item.amount_minor)} on ${formatDay(item.date)}`}
              onClick={() => { void store.open(key, item); window.history.replaceState(null, "", purchaseLink(key)) }}>{open ? "Reviewing this purchase" : "Review this purchase"}</Button>
          </li>
        })}</ul>
      </ScrollRegion>}
      {page.total > purchasesPerPage && <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" className={button} disabled={list.loading || page.offset === 0}
          onClick={() => void store.loadList(list.filter, Math.max(0, page.offset - purchasesPerPage))}>Previous purchases</Button>
        <p className="text-sm">Showing {first} to {last} of {page.total}</p>
        <Button variant="outline" className={button} disabled={list.loading || last >= page.total}
          onClick={() => void store.loadList(list.filter, page.offset + purchasesPerPage)}>Next purchases</Button>
      </div>}
    </>}
    {current && <PurchaseMatching id={current} />}
  </div>
}
