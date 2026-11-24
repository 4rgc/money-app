import { array, bool, ContractError, integer, nullable, object, oneOf, positiveId, text } from "./contract.ts"
import { canonicalCategories } from "./categorization.ts"

export type ReviewTransaction = {
  id: number
  import_id: number
  source_row: number
  date: string
  amount_cents: number
  account: string
  description: string
  category: string
  kind: string
  review_version: number
  manual_override: boolean
}
export type ReviewTransactionPage = {
  group_id: string
  revision: number
  offset: number
  total: number
  transactions: ReviewTransaction[]
}

export function validateReviewTransactionQuery(groupId: string, revision: number, offset: number, limit: number) {
  if (!/^[a-f0-9]{64}$/.test(groupId) || positiveId(revision) < 1 ||
    integer(offset) < 0 || offset > 1_000_000 || positiveId(limit) > 100) throw new ContractError()
}

export function parseReviewTransactions(value: unknown): ReviewTransactionPage {
  const item = object(value)
  const page = {
    group_id: text(item.group_id),
    revision: positiveId(item.revision),
    offset: integer(item.offset),
    total: integer(item.total),
    transactions: array(item.transactions, raw => {
      const row = object(raw)
      const date = text(row.date)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ContractError()
      return {
        id: positiveId(row.id), import_id: positiveId(row.import_id),
        source_row: positiveId(row.source_row), date,
        amount_cents: integer(row.amount_cents), account: text(row.account),
        description: text(row.description),
        ...reviewState(row),
      }
    }),
  }
  validateReviewTransactionQuery(page.group_id, page.revision, page.offset, 100)
  if (page.total < 0 || page.transactions.length > 100 ||
    page.transactions.length > Math.max(0, page.total - page.offset) ||
    new Set(page.transactions.map(row => row.id)).size !== page.transactions.length) throw new ContractError()
  return page
}

function reviewState(item: Record<string, unknown>) {
  const review_version = integer(item.review_version)
  if (review_version < 0) throw new ContractError()
  return {
    category: text(item.category),
    kind: oneOf(item.kind, ["expense", "income", "transfer", "investment", "contribution", "unreviewed"]),
    review_version, manual_override: bool(item.manual_override),
  }
}
export type PurchaseSave = {
  group_id: string; revision: number; transaction_id: number; review_version: number
  category: string; operation_id: string
}
export function validatePurchaseSave(input: PurchaseSave) {
  validateReviewTransactionQuery(input.group_id, input.revision, 0, 20)
  positiveId(input.transaction_id)
  if (integer(input.review_version) < 0 || !/^[a-f0-9]{32}$/.test(input.operation_id)) throw new ContractError()
  oneOf(input.category, canonicalCategories)
  return input
}
export function parsePurchaseState(value: unknown) {
  const item = object(value)
  const operation_id = nullable(item.operation_id, text)
  if (operation_id !== null && !/^[a-f0-9]{32}$/.test(operation_id)) throw new ContractError()
  return { transaction_id: positiveId(item.transaction_id), ...reviewState(item), operation_id }
}
export type PurchaseState = ReturnType<typeof parsePurchaseState>
export function parsePurchaseReceipt(value: unknown) {
  const item = object(value)
  const result = {
    ...parsePurchaseState(item), group_id: text(item.group_id),
    group_revision: positiveId(item.group_revision), remaining: integer(item.remaining),
  }
  if (!/^[a-f0-9]{64}$/.test(result.group_id) || result.remaining < 0) throw new ContractError()
  return result
}
