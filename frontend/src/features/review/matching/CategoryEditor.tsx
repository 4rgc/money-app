import { useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import { categoryNames, purchaseKey, type NativePurchase } from "@/lib/api/currency-matching"
import { ledgerWriteBusy, subscribeLedgerWrite } from "@/lib/state/ledger-write-lock"
import { nativeCategoryStore as store } from "./category-store"

const focus = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:ring-0"

export function NativeCategoryEditor({ purchase }: { purchase: NativePurchase }) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const busy = useSyncExternalStore(subscribeLedgerWrite, ledgerWriteBusy)
  const key = purchaseKey(purchase.group_id, purchase.event_key)
  if (purchase.transaction_id !== null) return <section aria-label="Category" className="space-y-1 border-t pt-4 text-sm">
    <p>Category: {purchase.category}. This purchase has a CAD transaction, so its category is edited in <a className={`underline underline-offset-4 ${focus}`} href="#transactions">Transactions</a> or the Review queue.</p></section>
  const draft = state.drafts[key], value = draft ?? (purchase.category === "Uncategorized" ? "" : purchase.category)
  const own = state.write?.key === key
  return <section aria-label="Category for this purchase" className="min-w-0 space-y-3 border-t pt-4">
    <h4 className="font-semibold">Category for this purchase</h4>
    <p className="text-sm">This purchase has no CAD amount, so it is not a transaction yet. A category saved here belongs to this one purchase. No rule is learned and nothing else changes.</p>
    <label htmlFor={`native-category-${key}`} className="block text-sm font-medium">Category for {purchase.description}</label>
    <select id={`native-category-${key}`} value={value} disabled={busy || own}
      className={`min-h-11 w-full min-w-0 rounded-md border border-foreground/60 bg-background px-3 text-foreground outline-offset-2 hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60 ${focus}`}
      onChange={event => store.edit(key, event.target.value)}>
      <option value="" disabled>Choose a category</option>
      {categoryNames.filter(name => name !== "Uncategorized").map(name => <option key={name} value={name}>{name}</option>)}
    </select>
    <div className="flex flex-wrap gap-3">
      <Button variant="outline" className={`min-h-11 h-auto whitespace-normal border-foreground/60 ${focus}`} disabled={busy || !draft}
        onClick={() => void store.save(key, purchase)}>Save category</Button>
      {draft && <Button variant="ghost" className={`min-h-11 ${focus}`} disabled={own} onClick={() => store.discard(key)}>Discard category choice</Button>}
    </div>
    {state.savedKey === key && state.message && <p role="status" className="text-sm">{state.message}</p>}
  </section>
}
