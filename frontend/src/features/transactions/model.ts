import type { ReviewFields, Transaction } from "@/lib/api/ledger"
import { formatCadCents, parseCadCents } from "@/lib/money/cad"

export const kindLabels = {
  unreviewed: "Unreviewed", expense: "Expense", income: "Income",
  transfer: "Transfer", paypal_transfer: "PayPal transfer",
  investment: "Investment trade", contribution: "Contribution",
}
export const transactionKey = (id: number) => `ledger:${id}`
export const reviewValues = (row: ReviewFields): ReviewFields => ({
  kind: row.kind, category: row.category, irregular: row.irregular, group_name: row.group_name,
})
export const transactionIntentValues = (row: Transaction): ReviewFields => ({
  ...reviewValues(row),
  kind: row.transaction_type ?? row.kind,
})
export const sameReview = (a: ReviewFields, b: ReviewFields) =>
  a.kind === b.kind && a.category === b.category &&
  a.irregular === b.irregular && a.group_name === b.group_name
export const isPending = (row: Transaction) => row.kind === "unreviewed" ||
  ((row.transaction_type ?? row.kind) === "expense" && row.kind === "expense" && row.category === "Uncategorized")

export type Filters = {
  search: string; from: string; to: string; minimum: string; maximum: string
  category: string; kind: string; account: string; regularity: string; pending: boolean
}
export const emptyFilters: Filters = {
  search: "", from: "", to: "", minimum: "", maximum: "",
  category: "", kind: "", account: "", regularity: "", pending: false,
}
export const filterLabels: Record<keyof Filters, string> = {
  search: "Search", from: "Date from", to: "Date to", minimum: "Minimum amount",
  maximum: "Maximum amount", category: "Category", kind: "Type", account: "Account",
  regularity: "Regularity", pending: "Pending only",
}
function bound(value: string) {
  if (!value.trim()) return undefined
  const cents = parseCadCents(value)
  return cents !== null && cents >= 0 ? cents : null
}
export function filterError(filters: Filters): string {
  const minimum = bound(filters.minimum), maximum = bound(filters.maximum)
  if (minimum === null || maximum === null)
    return "Enter non-negative CAD amounts with at most two decimal places."
  if (minimum !== undefined && maximum !== undefined && minimum > maximum)
    return "Minimum amount must not exceed maximum amount."
  if (filters.from && filters.to && filters.from > filters.to)
    return "Date from must not be after Date to."
  return ""
}
export function filterTransactions(rows: Transaction[], filters: Filters): Transaction[] {
  if (filterError(filters)) return []
  const minimum = bound(filters.minimum), maximum = bound(filters.maximum)
  const search = filters.search.trim().toLocaleLowerCase()
  return rows.filter((row) => {
    const amount = Math.abs(row.amount_cents)
    return (!search || row.description.toLocaleLowerCase().includes(search) ||
      (row.merchant_name ?? "").toLocaleLowerCase().includes(search)) &&
      (!filters.from || row.date >= filters.from) &&
      (!filters.to || row.date <= filters.to) &&
      (minimum == null || amount >= minimum) &&
      (maximum == null || amount <= maximum) &&
      (!filters.category || row.category.toLocaleLowerCase().includes(filters.category.trim().toLocaleLowerCase())) &&
       (!filters.kind || (row.transaction_type ?? row.kind) === filters.kind) &&
      (!filters.account || row.account === filters.account) &&
      (!filters.regularity || row.irregular === (filters.regularity === "irregular")) &&
      (!filters.pending || isPending(row))
  })
}

export type KnowledgeForm = {
  merchantId: string; name: string; country: string; remember: boolean
  allAccounts: boolean; institution: string; alwaysReview: boolean
  includeCategory: boolean
}
export const emptyKnowledge: KnowledgeForm = {
  merchantId: "", name: "", country: "", remember: false, allAccounts: false,
  institution: "", alwaysReview: false, includeCategory: false,
}

// Mirrors PRECISION in money/conversion_rules.py: JPY has no minor unit.
const minorDigits: Record<string, number> = { CAD: 2, USD: 2, EUR: 2, GBP: 2, JPY: 0 }
export function formatMinor(minor: number, currency: string): string {
  const digits = minorDigits[currency] ?? 2
  const absolute = BigInt(Math.abs(minor)), unit = 10n ** BigInt(digits)
  const text = digits === 0 ? `${absolute}`
    : `${absolute / unit}.${(absolute % unit).toString().padStart(digits, "0")}`
  return `${minor < 0 ? "-" : ""}${text} ${currency}`
}
export type AmountDisplay = {
  cad: string; label: "converted" | "no rate" | null; original: string | null; rateDate: string | null
}
export function amountDisplay(row: Transaction): AmountDisplay {
  const original = row.original_currency != null && row.original_amount_minor != null
    ? formatMinor(row.original_amount_minor, row.original_currency) : null
  if (row.cad_basis === "unavailable")
    return { cad: "Unavailable", label: "no rate", original, rateDate: null }
  if (row.cad_basis === "converted")
    return { cad: formatCadCents(row.amount_cents), label: "converted", original, rateDate: row.cad_rate_date ?? null }
  return { cad: formatCadCents(row.amount_cents), label: null, original: null, rateDate: null }
}
