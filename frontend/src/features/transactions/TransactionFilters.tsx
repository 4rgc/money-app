import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldLabel } from "@/components/ui/field"
import { transactionKinds } from "@/lib/api/ledger"
import { emptyFilters, filterError, filterLabels, kindLabels, type Filters } from "./model"
import { useTransactionsSession } from "./session"

export const selectClass = "h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"

export function TransactionFilters() {
  const { store, state } = useTransactionsSession()
  const filters = state.filters
  const set = (key: keyof Filters, value: string | boolean) => store.setFilters({ ...filters, [key]: value })
  const error = filterError(filters)
  const textField = (key: "search" | "from" | "to" | "minimum" | "maximum" | "category", label: string, type = "text") => (
    <Field key={key} className="min-w-0">
      <FieldLabel htmlFor={`transactions-filter-${key}`}>{label}</FieldLabel>
      <Input id={`transactions-filter-${key}`} type={type} value={filters[key]}
        inputMode={key === "minimum" || key === "maximum" ? "decimal" : undefined}
        aria-invalid={!!error && ["minimum", "maximum", "from", "to"].includes(key)}
        aria-describedby={error ? "transaction-filter-error" : undefined}
        onChange={(event) => set(key, event.target.value)} />
    </Field>
  )
  return (
    <section aria-label="Transaction filters" className="space-y-4">
      <div className="grid min-w-0 gap-4 sm:grid-cols-3">
        {textField("search", "Search transactions")}
        {textField("from", "Date from", "date")}
        {textField("to", "Date to", "date")}
      </div>
      <p className="text-sm text-muted-foreground">Search matches merchant or imported description. Filters combine and use saved values, not unsaved drafts.</p>
      <label className="flex min-h-9 w-fit items-center gap-2 text-sm">
        <input type="checkbox" checked={filters.pending} onChange={(event) => set("pending", event.target.checked)} />
        Pending only
      </label>
      <details open={state.additional} onToggle={(event) => store.setAdditional(event.currentTarget.open)}>
        <summary className="w-fit cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Additional filters</summary>
        <div className="grid min-w-0 gap-4 pt-3 sm:grid-cols-2 lg:grid-cols-3">
          {textField("minimum", "Minimum amount")}
          {textField("maximum", "Maximum amount")}
          {textField("category", "Filter category")}
          <Field><FieldLabel htmlFor="transactions-filter-kind">Filter transaction type</FieldLabel>
            <select id="transactions-filter-kind" className={selectClass} value={filters.kind} onChange={(event) => set("kind", event.target.value)}>
              <option value="">All types</option>
              {transactionKinds.map((kind) => <option key={kind} value={kind}>{kindLabels[kind]}</option>)}
            </select>
          </Field>
          <Field><FieldLabel htmlFor="transactions-filter-account">Filter account</FieldLabel>
            <select id="transactions-filter-account" className={selectClass} value={filters.account} onChange={(event) => set("account", event.target.value)}>
              <option value="">All accounts</option>
              {[...new Set(state.rows.map((row) => row.account))].map((account) => <option key={account}>{account}</option>)}
            </select>
          </Field>
          <Field><FieldLabel htmlFor="transactions-filter-regularity">Filter regularity</FieldLabel>
            <select id="transactions-filter-regularity" className={selectClass} value={filters.regularity} onChange={(event) => set("regularity", event.target.value)}>
              <option value="">All regularity</option><option value="regular">Regular</option><option value="irregular">Irregular</option>
            </select>
          </Field>
        </div>
        <p className="pt-2 text-sm text-muted-foreground">Amount bounds are absolute CAD amounts, inclusive, with up to two decimal places. Displayed amounts keep their original sign.</p>
      </details>
      {error && <p id="transaction-filter-error" role="alert" className="text-sm text-destructive">{error}</p>}
      <div aria-label="Active filters" className="flex flex-wrap items-center gap-2">
        {(Object.keys(filters) as (keyof Filters)[]).filter((key) => !!filters[key]).map((key) => (
          <Button key={key} variant="outline" size="sm" aria-label={`Remove ${filterLabels[key]} filter`}
            onClick={() => set(key, key === "pending" ? false : "")}>
            {filterLabels[key]}{key === "pending" ? "" : `: ${filters[key]}`} <span aria-hidden="true">×</span>
          </Button>
        ))}
        <Button variant="ghost" onClick={() => store.setFilters({ ...emptyFilters })}>Clear all</Button>
      </div>
    </section>
  )
}
