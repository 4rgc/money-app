import { ContractError, integer, nullable, object, oneOf, record } from "./contract.ts"
import { operationId } from "./accounts.ts"
import { month, nonnegative, opaque } from "./dashboard.ts"

export const budgetCategories = ["Dining", "Home", "Health", "Entertainment", "Groceries", "Transportation", "Shopping", "Utilities", "Other"] as const
export function parseBudget(value: unknown) {
  const item = object(value), category_targets = record(item.category_targets, nonnegative)
  if (Object.keys(category_targets).some(key => !budgetCategories.includes(key as typeof budgetCategories[number]))) throw new ContractError()
  const total = nonnegative(item.target_total_cents)
  const income = nullable(item.planned_income_cents, nonnegative)
  const capacity = nullable(item.planned_capacity_cents, integer)
  if (Object.values(category_targets).reduce((sum, cents) => sum + BigInt(cents), 0n) !== BigInt(total) ||
      (income === null ? capacity !== null : capacity === null || BigInt(income) - BigInt(total) !== BigInt(capacity))) throw new ContractError()
  return { month: month(item.month), revision: nonnegative(item.revision),
    planned_income_cents: income, category_targets, target_total_cents: total, planned_capacity_cents: capacity }
}
export type Budget = ReturnType<typeof parseBudget>
export type BudgetPayload = {
  month: string; expected_revision: number; operation_id: string; planned_income_cents: number | null
  category_targets: Record<string, number>; copy_from?: { month: string; revision: number }
}
export function validateBudgetPayload(payload: BudgetPayload) {
  month(payload.month); nonnegative(payload.expected_revision); operationId(payload.operation_id)
  if (payload.planned_income_cents !== null) nonnegative(payload.planned_income_cents)
  const targets = record(payload.category_targets, nonnegative)
  if (Object.keys(targets).some(key => !budgetCategories.includes(key as typeof budgetCategories[number])) ||
      Object.values(targets).reduce((sum, cents) => sum + BigInt(cents), 0n) > BigInt(Number.MAX_SAFE_INTEGER)) throw new ContractError()
  if (payload.copy_from) {
    month(payload.copy_from.month); nonnegative(payload.copy_from.revision)
    if (payload.copy_from.month === payload.month) throw new ContractError()
  }
}
export function parseReceipt(value: unknown) {
  const item = object(value)
  const hash = opaque(item.payload_hash)
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new ContractError()
  return { operation_id: operationId(item.operation_id),
    kind: oneOf(item.kind, ["budget", "group", "recurring", "reimbursement"] as const),
    payload_hash: hash, result: object(item.result) }
}
export type PlanningReceipt = ReturnType<typeof parseReceipt>
export function parseOperation(value: unknown) {
  const item = object(value), status = oneOf(item.status, ["saved", "absent"] as const)
  if (status === "absent") {
    if (item.receipt !== null) throw new ContractError()
    return { status, receipt: null }
  }
  return { status, receipt: parseReceipt(item.receipt) }
}
export function canonicalPayload(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalPayload).join(",")}]`
  if (value !== null && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalPayload(item)}`).join(",")}}`
  return JSON.stringify(value)
}
export async function payloadHash(payload: unknown): Promise<string> {
  const hash = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalPayload(payload)))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("")
}
export function receiptMatches(receipt: PlanningReceipt, payload: BudgetPayload, hash: string) {
  if (receipt.operation_id !== payload.operation_id || receipt.kind !== "budget" || receipt.payload_hash !== hash) return false
  try {
    const budget = parseBudget(receipt.result)
    return budget.month === payload.month && budget.revision === payload.expected_revision + 1 &&
      budget.planned_income_cents === payload.planned_income_cents &&
      canonicalPayload(budget.category_targets) === canonicalPayload(payload.category_targets)
  } catch { return false }
}
