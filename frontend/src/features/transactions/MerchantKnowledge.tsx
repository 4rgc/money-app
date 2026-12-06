import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldLabel } from "@/components/ui/field"
import type { Transaction } from "@/lib/api/ledger"
import { transactionKey } from "./model"
import { useTransactionsSession } from "./session"
import { selectClass } from "./TransactionFilters"

export function MerchantKnowledge({ row }: { row: Transaction }) {
  const { store, state } = useTransactionsSession()
  const form = store.form(row), key = transactionKey(row.id)
  const frozen = !!state.knowledgeWrite
  const blocked = frozen || Object.keys(state.writes).length > 0
  const set = (changes: Partial<typeof form>) => store.editKnowledge(row, { ...form, ...changes })
  const selectedMissing = form.merchantId && !state.merchants.some((item) => item.id === form.merchantId)
  const check = (label: string, field: "remember" | "allAccounts" | "alwaysReview" | "includeCategory") => (
    <label className="flex min-h-9 items-center gap-2 text-sm">
      <input type="checkbox" checked={form[field]} onChange={(event) => set({ [field]: event.target.checked })} />
      {label}
    </label>
  )
  return (
    <details className="min-w-0 border-t pt-3">
      <summary className="w-fit cursor-pointer rounded-sm py-2 font-medium focus-visible:outline-2 focus-visible:outline-ring">Use this decision again · optional</summary>
      <p className="py-3 text-sm text-muted-foreground">Ordinary Save is transaction-only. Reusable knowledge is a separate explicit action; merchant identity alone does not supply a category. Rules apply to matching future imports, not a historical rewrite.</p>
      {state.merchantError && <p role="alert" className="text-sm text-destructive">{state.merchantError}</p>}
      <fieldset disabled={blocked} className="min-w-0 space-y-4">
        <legend className="sr-only">Reusable merchant knowledge</legend>
        <Field><FieldLabel htmlFor={`merchant-${row.id}`}>Merchant identity</FieldLabel>
          <select id={`merchant-${row.id}`} className={selectClass} value={form.merchantId} onChange={(event) => set({ merchantId: event.target.value })}>
            <option value="">No merchant identity</option>
            {selectedMissing && <option value={form.merchantId}>{row.merchant_name || "Selected saved user merchant"}</option>}
            {state.merchants.map((merchant) => <option key={merchant.id} value={merchant.id}>{merchant.name}{merchant.country ? ` · ${merchant.country}` : ""}</option>)}
          </select>
        </Field>
        <Button variant="outline" size="sm" onClick={() => void store.loadMerchants()}>Reload saved merchants</Button>
        <details>
          <summary className="w-fit cursor-pointer rounded-sm py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring">Create a user merchant</summary>
          <div className="space-y-3 pt-2">
            <Field><FieldLabel htmlFor={`merchant-name-${row.id}`}>New merchant name</FieldLabel>
              <Input id={`merchant-name-${row.id}`} value={form.name} maxLength={200} onChange={(event) => set({ name: event.target.value })} />
            </Field>
            <Field><FieldLabel htmlFor={`merchant-country-${row.id}`}>Merchant country</FieldLabel>
              <select id={`merchant-country-${row.id}`} className={selectClass} value={form.country} onChange={(event) => set({ country: event.target.value })}>
                <option value="">Unknown</option><option value="CA">Canada</option><option value="JP">Japan</option>
              </select>
            </Field>
            <Button variant="outline" disabled={blocked} onClick={() => void store.createMerchant(row)}>Create merchant</Button>
          </div>
        </details>
        {check("Include this category in the rule", "includeCategory")}
        <p className="text-sm text-muted-foreground">Unchecked means identity-only unless Always review is selected. Uncategorized never supplies a category. A checked category uses the currently edited transaction category.</p>
        {check("Remember for merchant", "remember")}
        <p className="text-sm text-muted-foreground">Unchecked: exact original description only. Checked: requires an explicit merchant identity and also saves a merchant default within the chosen scope.</p>
        {check("All accounts", "allAccounts")}
        <p className="break-words text-sm text-muted-foreground [overflow-wrap:anywhere]">{form.allAccounts ? "Account scope: all accounts." : `Account scope: ${row.account}.`}</p>
        <Field><FieldLabel htmlFor={`institution-${row.id}`}>Institution scope</FieldLabel>
          <Input id={`institution-${row.id}`} value={form.institution} maxLength={100} onChange={(event) => set({ institution: event.target.value })} />
          <p className="text-sm text-muted-foreground">Optional explicit institution; blank applies to all institutions. Account names do not establish institution or country.</p>
        </Field>
        {check("Always review", "alwaysReview")}
        <Button variant="outline" disabled={blocked} onClick={() => void store.saveKnowledge(row)}>
          {form.remember ? "Save merchant rule" : "Save exact-description rule"}
        </Button>
      </fieldset>
      <p role="status" aria-label="Rule save status" className="pt-3 text-sm">{state.knowledgeMessages[key] ?? ""}</p>
    </details>
  )
}
