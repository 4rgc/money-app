import { array, bool, ContractError, integer, nullable, object, oneOf, positiveId, text } from "./contract.ts"
import { nonnegative } from "./dashboard.ts"
import { transactionKinds } from "./ledger.ts"
import { operationId } from "./accounts.ts"

export type RuleScope = { rule_kind: "category" | "type"; source: "ledger" | "samples"; rule_id: number; revision: number; source_hash?: string }
export type RuleView = "applied" | "matches"
export type DeletePayload = { rule_id: number; revision: number; action: "delete"; preview_token: string; operation_id: string; source?: "ledger" | "samples" }
export function fingerprint(value: unknown) {
  const hash = text(value)
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new ContractError()
  return hash
}
export function validateRuleScope(scope: RuleScope) {
  oneOf(scope.rule_kind, ["category", "type"] as const)
  oneOf(scope.source, ["ledger", "samples"] as const)
  positiveId(scope.rule_id); positiveId(scope.revision)
  if (scope.rule_kind === "type" && scope.source !== "ledger") throw new ContractError()
  if (scope.source === "samples") fingerprint(scope.source_hash)
}
function impacts(value: unknown) {
  const item = object(value)
  return { pending: nonnegative(item.pending), derived: nonnegative(item.derived), protected: nonnegative(item.protected) }
}
export function parseRuleTransactions(value: unknown) {
  const item = object(value)
  const source = oneOf(item.source, ["ledger", "samples"] as const)
  const rule_kind = oneOf(item.rule_kind, ["category", "type"] as const)
  const source_hash = nullable(item.source_hash, fingerprint)
  if (source === "samples" ? !source_hash || rule_kind !== "category" : source_hash !== null) throw new ContractError()
  const view = oneOf(item.view, ["applied", "matches"] as const)
  const rawCounts = object(item.counts)
  const counts = { applied: nonnegative(rawCounts.applied), matching: nonnegative(rawCounts.matching),
    protected: nonnegative(rawCounts.protected), eligible: nonnegative(rawCounts.eligible) }
  if (counts.protected > counts.matching || counts.eligible > counts.matching) throw new ContractError()
  const items = array(item.items, value => {
    const row = object(value)
    const record_kind = oneOf(row.record_kind, ["transaction", "sample_evidence"] as const)
    const transaction_id = nullable(row.transaction_id, positiveId), evidence_id = nullable(row.evidence_id, text)
    const date = nullable(row.date, text), account = nullable(row.account, text), amount_cents = nullable(row.amount_cents, integer)
    const transaction_type = nullable(row.transaction_type, value => oneOf(value, transactionKinds))
    const review_version = nullable(row.review_version, nonnegative)
    if (source === "ledger" ? record_kind !== "transaction" || transaction_id === null || evidence_id !== null ||
        date === null || !/^\d{4}-\d{2}-\d{2}$/.test(date) || account === null || amount_cents === null || transaction_type === null || review_version === null
      : record_kind !== "sample_evidence" || transaction_id !== null || !evidence_id || date !== null || account !== null ||
        amount_cents !== null || transaction_type !== null || review_version !== null) throw new ContractError()
    const applied = bool(row.applied), matches = bool(row.matches), protectedDecision = bool(row.protected), eligible = bool(row.eligible)
    if ((view === "applied" ? !applied : !matches) || eligible && (protectedDecision || applied)) throw new ContractError()
    return { record_kind, transaction_id, evidence_id, date, account, amount_cents, transaction_type, review_version,
      description: text(row.description), category: text(row.category), applied, matches, protected: protectedDecision, eligible, reason: text(row.reason) }
  })
  const offset = nonnegative(item.offset), limit = positiveId(item.limit), total = nonnegative(item.total)
  if (limit > 100 || offset > 1_000_000 || items.length !== Math.min(limit, Math.max(0, total - offset)) ||
      total !== (view === "applied" ? counts.applied : counts.matching)) throw new ContractError()
  const ids = items.map(row => row.transaction_id ?? row.evidence_id)
  if (new Set(ids).size !== ids.length) throw new ContractError()
  return { source, source_hash, rule_kind, rule_id: positiveId(item.rule_id), revision: positiveId(item.revision),
    view, snapshot_id: fingerprint(item.snapshot_id), offset, limit, total, counts, preview_impacts: impacts(item.preview_impacts), items }
}
export type RuleTransactions = ReturnType<typeof parseRuleTransactions>
export function parseDeletePreview(value: unknown, scope: RuleScope) {
  const item = object(value)
  if (positiveId(item.rule_id) !== scope.rule_id) throw new ContractError()
  const preview_token = text(item.preview_token)
  if (!preview_token) throw new ContractError()
  if (scope.rule_kind === "type") {
    if (positiveId(item.revision) !== scope.revision || item.action !== "delete") throw new ContractError()
    return { preview_token, impacts: impacts(item.impacts) }
  }
  if (item.changed !== false) throw new ContractError()
  return { preview_token, impacts: { pending: nonnegative(item.affected_pending),
    derived: nonnegative(item.affected_automatic), protected: nonnegative(item.protected_manual) } }
}
export function parseDeleteReceipt(value: unknown) {
  const receipt = object(value), result = object(receipt.result)
  const kind = oneOf(receipt.kind, ["category_rule_delete", "type_rule_delete"] as const)
  if (result.deleted !== true || result.active !== 0 || result.action !== "delete") throw new ContractError()
  const source = kind === "category_rule_delete" ? oneOf(result.source, ["ledger", "samples"] as const) : "ledger"
  return { operation_id: operationId(receipt.operation_id), kind, payload_hash: fingerprint(receipt.payload_hash),
    result: { rule_id: positiveId(result.rule_id), revision: positiveId(result.revision), source, deleted: true as const } }
}
export type DeleteReceipt = ReturnType<typeof parseDeleteReceipt>
export function deleteReceiptMatches(receipt: DeleteReceipt, scope: RuleScope, payload: DeletePayload, hash: string) {
  return receipt.operation_id === payload.operation_id && receipt.payload_hash === hash &&
    receipt.kind === (scope.rule_kind === "category" ? "category_rule_delete" : "type_rule_delete") &&
    receipt.result.rule_id === scope.rule_id && receipt.result.revision === scope.revision + 1 && receipt.result.source === scope.source
}
