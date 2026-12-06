import { useSyncExternalStore } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { canonicalCategories } from "@/lib/api/categorization"
import { formatCadCents } from "@/lib/money/cad"
import { transferStore } from "./transfer-store"

export function TransferQueue() {
  const state = useSyncExternalStore(transferStore.subscribe, transferStore.getSnapshot)
  return <section aria-labelledby="review-transfers-heading" className="min-w-0 space-y-4">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 id="review-transfers-heading" className="text-lg font-semibold">Unmatched Transfers</h2>
        <p className="text-sm text-muted-foreground">Each item is an unpaired account movement. Category edits keep it eligible for a later match.</p></div>
      <Button variant="outline" disabled={state.loading || state.write?.status === "pending"} onClick={() => void transferStore.load()}>Refresh Transfers</Button>
    </header>
    {state.write && <Alert role={state.write.status === "uncertain" ? "alert" : "status"}>
      <AlertTitle>{state.write.status === "pending" ? "Saving Transfer category" : state.write.status === "uncertain" ? "Transfer save outcome unknown" : "Transfer changed elsewhere"}</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-3">
        <span>{state.message}</span>
        {state.write.status !== "pending" && <Button variant="outline" disabled={state.loading} onClick={() => void transferStore.reloadSaved()}>Reload saved state</Button>}
      </AlertDescription>
    </Alert>}
    {state.write?.status === "conflict" && state.compared && <section aria-label="Saved Transfer comparison" className="space-y-3 rounded-md border p-3">
      <h3 className="font-medium">Loaded saved values</h3>
      <p>{state.compared.category} · {state.compared.transfer_status === "paired" ? `Personal transfer, paired transaction ${state.compared.paired_transaction_id}` : state.compared.transfer_status === "legacy" ? "Previously confirmed transfer" : state.compared.transfer_status === "unpaired" ? "Unmatched Transfer" : "No longer classified as Transfer"}</p>
      <p className="text-sm">Your category draft remains in this session. Compare the saved state before choosing what to keep.</p>
      <div className="flex flex-wrap gap-2">
        {state.compared.transfer_status === "unpaired" && <Button variant="outline" className="min-h-11" onClick={() => transferStore.rebase(state.compared!, true)}>Keep draft and rebase</Button>}
        <Button variant="outline" className="min-h-11" onClick={() => transferStore.rebase(state.compared!, false)}>Use loaded saved category</Button>
      </div>
    </section>}
    {state.error && <Alert role="alert"><AlertTitle>Transfers could not load</AlertTitle><AlertDescription>{state.error} <Button variant="outline" onClick={() => void transferStore.load()}>Retry loading Transfers</Button></AlertDescription></Alert>}
    {state.loading && <p role="status">Loading unmatched Transfers…</p>}
    {state.loaded && !state.rows.length && !state.error && <p>No unmatched Transfers. Confirm Transfer in Review or choose it for a transaction to add one.</p>}
    {!!state.rows.length && <>
      <p aria-live="polite" className="text-sm">{state.rows.length} unmatched Transfer{state.rows.length === 1 ? "" : "s"}</p>
      <ScrollRegion label="Scrollable unmatched Transfers" reserve={40}>
        <ul className="min-w-0 divide-y rounded-md border">
          {state.rows.map(row => {
            const draft = state.drafts[row.id]
            const category = draft?.category ?? row.category
            const busy = state.write?.id === row.id
            const labelId = `transfer-category-label-${row.id}`
            return <li key={row.id} className="min-w-0 space-y-3 p-3">
              <dl className="grid min-w-0 gap-x-4 gap-y-2 sm:grid-cols-2">
                <div><dt className="text-xs text-muted-foreground">Date</dt><dd>{row.date}</dd></div>
                <div><dt className="text-xs text-muted-foreground">Signed CAD amount</dt><dd className="tabular-nums">{formatCadCents(row.amount_cents)}</dd></div>
                <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Description</dt><dd className="break-words [overflow-wrap:anywhere]">{row.description}</dd></div>
                <div><dt className="text-xs text-muted-foreground">Account</dt><dd className="break-words [overflow-wrap:anywhere]">{row.account}</dd></div>
                <div><dt className="text-xs text-muted-foreground">Treatment while unmatched</dt><dd>{row.amount_cents < 0 ? "Expense" : row.amount_cents > 0 ? "Expense offset, not income" : "No spending effect"}</dd></div>
              </dl>
              <div className="flex min-w-0 flex-wrap items-end gap-3">
                <label id={labelId} className="flex min-h-11 min-w-48 flex-col gap-1 text-sm">
                  Category for transfer
                  <select aria-labelledby={labelId} className="min-h-11 rounded-md border bg-background px-3"
                    value={category} disabled={!!state.write}
                    onChange={event => transferStore.edit(row, event.target.value)}>
                    {!canonicalCategories.includes(category as typeof canonicalCategories[number]) && <option value={category}>{category}</option>}
                    {canonicalCategories.map(item => <option key={item} value={item}>{item}</option>)}
                  </select>
                </label>
                <Button className="min-h-11" disabled={!!state.write || !draft || !category.trim()} onClick={() => void transferStore.save(row)}>Save category</Button>
                {!busy && state.message && <span role="status" className="text-sm">{state.message}</span>}
              </div>
            </li>
          })}
        </ul>
      </ScrollRegion>
    </>}
  </section>
}
