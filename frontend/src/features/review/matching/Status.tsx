import { useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import { formatDay, formatMinor } from "./model"
import { purchaseLink } from "./hash"
import { currencyMatchStore as matches } from "./store"
import { nativeCategoryStore as categories } from "./category-store"

const focus = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:ring-0"
const wrap = "mb-5 min-w-0 space-y-3 rounded-md border p-4 [&_button]:border-foreground/60 [&_button]:focus-visible:outline-2 [&_button]:focus-visible:outline-solid [&_button]:focus-visible:outline-foreground [&_button]:focus-visible:ring-0"

export function CurrencyMatchStatus() {
  const state = useSyncExternalStore(matches.subscribe, matches.getSnapshot)
  const cat = useSyncExternalStore(categories.subscribe, categories.getSnapshot)
  return <>
    {state.write && <section aria-label="PayPal charge match status" role={state.write.status === "uncertain" ? "alert" : "status"} className={wrap}>
      <p>{state.message}</p>
      <p className="wrap-anywhere text-sm">Matching {state.write.preview.charge.account_name} {formatMinor(state.write.preview.charge.currency, state.write.preview.charge.amount_minor)} on {formatDay(state.write.preview.charge.date)} {state.write.preview.charge.description ? `(${state.write.preview.charge.description})` : ""} to {state.write.preview.purchase.account_name} purchase of {formatMinor(state.write.preview.purchase.currency, state.write.preview.purchase.amount_minor)} on {formatDay(state.write.preview.purchase.date)}. Your confirmed choice stays frozen while you navigate.</p>
      {state.write.status === "uncertain" && <Button variant="outline" className="min-h-11 h-auto whitespace-normal" disabled={state.checking}
        onClick={() => void matches.reconcile()}>{state.checking ? "Checking exact match operation…" : "Check exact match operation"}</Button>}
      <a className={`inline-flex min-h-11 items-center underline underline-offset-4 ${focus}`} href={purchaseLink(state.write.key)}>Return to this PayPal purchase</a>
    </section>}
    {cat.write && <section aria-label="PayPal purchase category status" role={cat.write.status === "uncertain" ? "alert" : "status"} className={wrap}>
      <p>{cat.message}</p>
      <p className="wrap-anywhere text-sm">Saving {cat.write.payload.category} for {cat.write.purchase.description}. The choice stays frozen while you navigate.</p>
      {cat.write.status === "uncertain" && <Button variant="outline" className="min-h-11 h-auto whitespace-normal" disabled={cat.checking}
        onClick={() => void categories.reconcile()}>{cat.checking ? "Checking exact category operation…" : "Check exact category operation"}</Button>}
      <a className={`inline-flex min-h-11 items-center underline underline-offset-4 ${focus}`} href={purchaseLink(cat.write.key)}>Return to this PayPal purchase</a>
    </section>}
  </>
}
