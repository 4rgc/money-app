import { array, bool, integer, nullable, object, oneOf, positiveId, text } from "./contract.ts"
import { nonnegative } from "./dashboard.ts"
import { canonicalPayload } from "./planning.ts"
export function parseGroup(value: unknown) {
  const item = object(value)
  return { id: positiveId(item.id), name: text(item.name), start_year: positiveId(item.start_year),
    planned_cents: nonnegative(item.planned_cents), complete: bool(item.complete), revision: nonnegative(item.revision) }
}
export type IrregularPlan = ReturnType<typeof parseGroup>
export type GroupPayload = { id: number | null; expected_revision: number; operation_id: string; name: string
  start_year: number; planned_cents: number; complete: boolean }
export function groupMatches(result: IrregularPlan, payload: GroupPayload) {
  return result.revision === payload.expected_revision + 1 && (payload.id === null || result.id === payload.id) &&
    result.name === payload.name && result.start_year === payload.start_year &&
    result.planned_cents === payload.planned_cents && result.complete === payload.complete
}
export function parseAllocationSet(value: unknown) {
  const item = object(value)
  return { incoming_transaction_id: positiveId(item.incoming_transaction_id), revision: nonnegative(item.revision),
    remainder_kind: oneOf(item.remainder_kind, ["expense", "income", "unreviewed"] as const),
    review_version: item.review_version === undefined ? null : nonnegative(item.review_version),
    allocations: array(item.allocations, value => {
      const row = object(value)
      return { expense_transaction_id: positiveId(row.expense_transaction_id), amount_cents: positiveId(row.amount_cents) }
    }) }
}
export function parseReimbursements(value: unknown) {
  const item = object(value)
  const original = (value: unknown) => {
    const row = object(value)
    return { id: positiveId(row.id), date: text(row.date), description: text(row.description), account: text(row.account),
      amount_cents: integer(row.amount_cents), available_cents: nonnegative(row.available_cents), category: text(row.category),
      irregular: bool(row.irregular), group_name: text(row.group_name), review_version: nonnegative(row.review_version),
      allocated_cents: row.allocated_cents === undefined ? null : positiveId(row.allocated_cents),
      reason: row.reason === undefined ? "Saved linked original; inspect before changing its allocation." : text(row.reason) }
  }
  return { reimbursements: array(item.reimbursements, parseAllocationSet),
    incoming_transaction: nullable(item.incoming_transaction, value => {
      const row = object(value)
      return { id: positiveId(row.id), date: text(row.date), amount_cents: integer(row.amount_cents),
        kind: text(row.kind), category: text(row.category), irregular: bool(row.irregular), group_name: text(row.group_name),
        review_version: nonnegative(row.review_version) }
    }),
    candidates: array(item.candidates, original),
    linked_originals: item.linked_originals === undefined ? [] : array(item.linked_originals, original),
    candidate_total: nonnegative(item.candidate_total),
    candidate_offset: item.candidate_offset === undefined ? 0 : nonnegative(item.candidate_offset),
    candidate_limit: item.candidate_limit === undefined ? 100 : positiveId(item.candidate_limit) }
}
export type Reimbursements = ReturnType<typeof parseReimbursements>
export type ReimbursementPayload = { incoming_transaction_id: number; expected_review_version: number
  expected_revision: number; operation_id: string; remainder_kind: "expense" | "income" | "unreviewed"
  allocations: { expense_transaction_id: number; expected_review_version: number; amount_cents: number }[] }
export function allocationMatches(result: ReturnType<typeof parseAllocationSet>, payload: ReimbursementPayload) {
  return result.incoming_transaction_id === payload.incoming_transaction_id && result.revision === payload.expected_revision + 1 &&
    result.review_version === payload.expected_review_version + 1 && result.remainder_kind === payload.remainder_kind &&
    canonicalPayload([...result.allocations].sort((a, b) => a.expense_transaction_id - b.expense_transaction_id)) ===
    canonicalPayload(payload.allocations.map(({ expense_transaction_id, amount_cents }) => ({ expense_transaction_id, amount_cents }))
      .sort((a, b) => a.expense_transaction_id - b.expense_transaction_id))
}
