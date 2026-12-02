import { useEffect, useState } from "react"
import { purchaseKey, type NativePurchase } from "@/lib/api/currency-matching"
import { conditionLabel, formatDay, formatMinor } from "./model"
import { purchaseLink } from "./hash"
import { currencyMatchStore } from "./store"

const focus = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:ring-0"

export function GroupPurchases({ groupId }: { groupId: string }) {
  const [state, setState] = useState<{ groupId: string; items: NativePurchase[] | null; failed: boolean }>({ groupId: "", items: null, failed: false })
  useEffect(() => {
    let active = true
    currencyMatchStore.purchasesInGroup(groupId)
      .then(items => { if (active) setState({ groupId, items, failed: items === null }) })
      .catch(() => { if (active) setState({ groupId, items: null, failed: true }) })
    return () => { active = false }
  }, [groupId])
  if (state.groupId !== groupId) return null
  if (state.failed) return <p role="status" className="text-sm">The foreign-currency purchases in this group could not be read. Reopen this group to retry.</p>
  if (!state.items?.length) return null
  return <section aria-label="Foreign-currency PayPal purchases in this group" className="min-w-0 space-y-2 border-y py-3">
    <h3 className="font-medium">PayPal purchases in a foreign currency</h3>
    <ul className="space-y-2">{state.items.map(item => <li key={purchaseKey(item.group_id, item.event_key)} className="min-w-0 space-y-1">
      <p className="wrap-anywhere">{item.description}, {formatMinor(item.currency, item.amount_minor)} on {formatDay(item.date)}. {item.conditions.length ? item.conditions.map(conditionLabel).join(". ") + "." : "Nothing open."}</p>
      <a className={`inline-flex min-h-11 items-center underline underline-offset-4 ${focus}`} href={purchaseLink(purchaseKey(item.group_id, item.event_key))}>Review matching for {item.description}</a>
    </li>)}</ul>
  </section>
}
