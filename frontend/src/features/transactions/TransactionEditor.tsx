import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldLabel } from "@/components/ui/field"
import { transactionKinds, type ReviewFields, type Transaction } from "@/lib/api/ledger"
import { kindLabels, transactionKey } from "./model"
import { useTransactionsSession } from "./session"
import { TransactionEvidence } from "./TransactionEvidence"
import { MerchantKnowledge } from "./MerchantKnowledge"
import { selectClass } from "./TransactionFilters"
import { RefundAllocations } from "./RefundAllocations"

function ReviewComparison({ values, label }: { values: ReviewFields; label: string }) {
  return <div className="min-w-0 space-y-1"><h4 className="font-medium">{label}</h4>
    <p className="break-words [overflow-wrap:anywhere]">Type: {kindLabels[values.kind]} · Category: {values.category}</p>
    <p className="break-words [overflow-wrap:anywhere]">Regularity: {values.irregular ? "Irregular" : "Regular"} · Group: {values.group_name || "None"}</p>
  </div>
}

export function TransactionEditor({ row }: { row: Transaction }) {
  const { store, state } = useTransactionsSession()
  const values = store.values(row), key = transactionKey(row.id)
  const write = state.writes[key], comparison = state.comparisons[key]
  const set = (changes: Partial<ReviewFields>) => store.edit(row, { ...values, ...changes })
  const frozen = !!state.knowledgeWrite
  const canRebase = !!comparison && (!write || write.status === "conflict")
  return (
    <section aria-label="Transaction editor" data-testid="transaction-editor" data-transaction-id={row.id}
      className="min-w-0 space-y-6 rounded-lg border bg-card p-4">
      <h2 className="text-section-title font-semibold">Edit transaction</h2>
      <TransactionEvidence row={row} />
      <form className="min-w-0 space-y-4" onSubmit={(event) => { event.preventDefault(); void store.save(row) }}>
        <fieldset disabled={frozen} className="min-w-0 space-y-4">
          <legend className="sr-only">Derived review fields</legend>
          <Field><FieldLabel htmlFor={`transaction-type-${row.id}`}>Transaction type</FieldLabel>
            <select id={`transaction-type-${row.id}`} className={selectClass} value={values.kind}
              onChange={(event) => set({ kind: event.target.value as ReviewFields["kind"] })}>
              {transactionKinds.map((kind) => <option key={kind} value={kind}>{kindLabels[kind]}</option>)}
            </select>
          </Field>
          {values.kind !== "expense" && <p className="text-sm text-muted-foreground">
              {values.kind === "unreviewed" ? "Unreviewed transactions remain pending." : values.kind === "paypal_transfer"
                ? row.paypal_transfer_status === "matched" ? "PayPal funding movement matched a bank-side movement. It is not a spending category."
                  : "PayPal funding movement is awaiting eligible bank evidence. It is not a spending category."
                : values.kind === "transfer"
               ? row.transfer_status === "paired" ? "Personal transfer. Both matched account movements are excluded from income and spending."
                 : row.transfer_status === "legacy" ? "Previously confirmed transfer. It remains excluded from spending, with no matched counterpart recorded."
                 : "Unmatched Transfer counts as an expense or expense offset in its category, defaulting to Other. It is not income."
               : `${kindLabels[values.kind]} is excluded from spending.`}
            {" "}Changing type never changes the original signed amount. Existing category, regularity and group values are retained independently.
          </p>}
           <div className={values.kind === "expense" || values.kind === "transfer" ? "space-y-4" : "hidden"}>
            <Field><FieldLabel htmlFor={`transaction-category-${row.id}`}>Category</FieldLabel>
              <Input id={`transaction-category-${row.id}`} value={values.category} required maxLength={100}
                onChange={(event) => set({ category: event.target.value })} />
            </Field>
          </div>
           {values.kind !== "expense" && values.kind !== "transfer" && <p className="break-words text-sm text-muted-foreground [overflow-wrap:anywhere]">Retained category: {values.category}. PayPal transfer is a movement type, not a spending category. Category learning controls are hidden for non-expenses and movements.</p>}
          {row.transfer_status === "paired" && row.paired_transaction_id !== null &&
            <p className="break-words text-sm font-medium">Personal transfer · paired transaction {row.paired_transaction_id}</p>}
          {row.transfer_status === "legacy" &&
            <p className="text-sm font-medium">Previously confirmed transfer · no pair is recorded</p>}
           {values.kind !== "paypal_transfer" && <label className="flex min-h-9 items-center gap-2 text-sm">
             <input type="checkbox" checked={values.irregular} onChange={(event) => set({ irregular: event.target.checked })} />
             Irregular expense
           </label>}
          <Field><FieldLabel htmlFor={`transaction-group-${row.id}`}>Group</FieldLabel>
            <Input id={`transaction-group-${row.id}`} maxLength={100} value={values.group_name} onChange={(event) => set({ group_name: event.target.value })} />
          </Field>
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!!write || !!state.reloading[key] || frozen}>Save transaction</Button>
          <Button type="button" variant="outline" disabled={write?.status === "pending" || !!state.reloading[key]}
            onClick={() => void store.reloadSaved(row.id)}>
            {write?.status === "uncertain" ? "Reload saved state" : "Reload saved values"}
          </Button>
        </div>
        <p role="status" aria-label="Transaction save status" className="text-sm">{state.messages[key] ?? ""}</p>
        {write && <p className="text-sm font-medium">{write.status === "pending" ? "Save pending" : write.status === "conflict" ? "Conflict · compare saved values before saving again" : "Uncertain write · locked against replay"}</p>}
      </form>
      {comparison && (
        <section aria-label="Saved values comparison" className="min-w-0 space-y-4 border-t pt-4 text-sm">
          <ReviewComparison values={comparison} label="Loaded saved values" />
          <ReviewComparison values={values} label="Your current draft" />
          {write && <ReviewComparison values={write.values} label="Submitted values" />}
          {canRebase && <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={!!state.reloading[key] || frozen} onClick={() => store.rebase(row.id, true)}>Keep draft and rebase</Button>
            <Button variant="outline" disabled={!!state.reloading[key] || frozen} onClick={() => store.rebase(row.id, false)}>Use loaded saved values</Button>
          </div>}
        </section>
      )}
      {values.kind === "expense" && <MerchantKnowledge row={row} />}
      {row.amount_cents > 0 && ["expense", "income", "unreviewed"].includes(row.transaction_type ?? row.kind) && <RefundAllocations key={row.id} row={row} />}
    </section>
  )
}
