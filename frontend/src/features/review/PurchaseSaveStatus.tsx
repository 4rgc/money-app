import { useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { formatCadCents } from "@/lib/money/cad"
import { useReviewSession } from "./session"

export function PurchaseSaveStatus({ onReload }: { onReload(): void }) {
  const { purchases } = useReviewSession()
  const state = useSyncExternalStore(purchases.subscribe, purchases.getSnapshot)
  const operation = state.operation
  const retained = Object.entries(state.drafts).filter(([id]) => state.rows[Number(id)]?.manual_override && Number(id) !== operation?.row.id)
  if (!state.message && !retained.length) return null
  return <section aria-label="Individual category save" className="min-w-0 space-y-3 rounded-md border p-3 text-sm">
    <p role={operation?.status === "uncertain" || operation?.status === "conflict" ? "alert" : "status"}>{state.message}</p>
    {operation && <p className="break-words [overflow-wrap:anywhere]">
      {operation.row.description} · {operation.row.date} · {formatCadCents(operation.row.amount_cents)}
      {" · "}Your choice: {state.drafts[operation.row.id]?.category ?? operation.request.category}
    </p>}
    {state.comparison && <p>Saved category: {state.comparison.category}. Saved type: {state.comparison.kind}.</p>}
    {operation && operation.status !== "pending" && <div className="flex flex-wrap gap-2">
      {operation.status === "refresh"
        ? <Button className="min-h-11 whitespace-normal" variant="outline" onClick={onReload}>Reload remaining group</Button>
        : <Button className="min-h-11 whitespace-normal" variant="outline" disabled={state.reloading}
          onClick={() => void purchases.reloadSaved()}>Load saved category state</Button>}
      {operation.status === "conflict" && state.comparison && <>
        <Button className="min-h-11 whitespace-normal" variant="outline" onClick={() => purchases.discardConflict()}>Discard conflicting correction</Button>
        <a href="#transactions" className="inline-flex min-h-11 items-center rounded-sm px-2 underline focus-visible:outline-2 focus-visible:outline-ring">Edit in Transactions</a>
      </>}
    </div>}
      {!!retained.length && <div className="space-y-2">
        <h3 className="font-medium">Later unsaved category choices</h3>
        <ScrollRegion label="Later unsaved category choices" reserve={80} className="space-y-2">
        {retained.map(([id, draft]) => <div key={id} className="space-y-2">
        <p className="break-words [overflow-wrap:anywhere]">{state.rows[Number(id)].description}: saved {state.rows[Number(id)].category}; your later choice {draft.category} is not saved.</p>
        <a href="#transactions" className="inline-flex min-h-11 items-center rounded-sm px-2 underline focus-visible:outline-2 focus-visible:outline-ring">Edit in Transactions</a>
        <Button variant="ghost" className="min-h-11 whitespace-normal" onClick={() => purchases.discard(Number(id))}>Discard later choice</Button>
        </div>)}
        </ScrollRegion>
      </div>}
  </section>
}
