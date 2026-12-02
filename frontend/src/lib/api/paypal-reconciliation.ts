import { array, bool, ContractError, integer, object, oneOf, positiveId, text } from "./contract.ts"
import { nonnegative, opaque } from "./dashboard.ts"
import { operationId } from "./accounts.ts"
import { canonicalPayload, payloadHash } from "./planning.ts"
import { createApiTransport } from "./transport.ts"

const categories = ["Dining", "Home", "Health", "Entertainment", "Groceries", "Transportation", "Shopping", "Utilities", "Other", "Uncategorized"] as const
function hash(value: unknown) {
  const result = text(value)
  if (!/^[a-f0-9]{64}$/.test(result)) throw new ContractError()
  return result
}
function flag(value: unknown) {
  if (value !== 0 && value !== 1) throw new ContractError()
  return value
}
function metadata(value: unknown) {
  const row = object(value)
  return { category: oneOf(row.category, categories), irregular: flag(row.irregular), group_name: text(row.group_name) }
}
function transaction(value: unknown) {
  const row = object(value), amount_cents = integer(row.amount_cents), date = text(row.date)
  if (amount_cents >= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ContractError()
  return { id: positiveId(row.id), account: opaque(row.account), date,
    description: text(row.description), amount_cents, ...metadata(row),
    review_version: nonnegative(row.review_version), manual_override: flag(row.manual_override) }
}
export function parseReconciliation(value: unknown) {
  const row = object(value), bank = transaction(row.bank), merchant = transaction(row.merchant),
    before_cents = nonnegative(row.before_cents), after_cents = nonnegative(row.after_cents)
  if (bank.id === merchant.id || bank.account === merchant.account ||
      bank.amount_cents !== merchant.amount_cents ||
      before_cents !== -bank.amount_cents - merchant.amount_cents || after_cents !== -merchant.amount_cents) throw new ContractError()
  let knowledge = null
  if (row.knowledge !== null) {
    const item = object(row.knowledge)
    knowledge = { bank_description: text(item.bank_description), bank_account: text(item.bank_account),
      institution: text(item.institution), source_type: text(item.source_type), country: text(item.country),
      direction: oneOf(item.direction, ["outflow"]), merchant_description: text(item.merchant_description),
      merchant_account: text(item.merchant_account), merchant_institution: oneOf(item.merchant_institution, ["PayPal"]),
      category: oneOf(item.category, categories) }
  }
  const remember = bool(row.remember)
  if (remember !== (knowledge !== null)) throw new ContractError()
  const merchant_after = metadata(row.merchant_after)
  if (bank.category === "Uncategorized" || canonicalPayload(merchant_after) !== canonicalPayload(metadata(bank)) ||
      (knowledge && (knowledge.category !== bank.category || knowledge.bank_account !== bank.account ||
        knowledge.merchant_account !== merchant.account))) throw new ContractError()
  const rule = row.bank_type_rule === null ? null : object(row.bank_type_rule)
  return { workspace_id: opaque(row.workspace_id), policy: opaque(row.policy), bank, merchant,
    group_id: hash(row.group_id), funding_event_key: hash(row.funding_event_key),
    merchant_after, before_cents, after_cents, knowledge,
    bank_type_rule: rule ? { id: positiveId(rule.id), kind: text(rule.kind), description: text(rule.description) } : null,
    include_manual: bool(row.include_manual), remember }
}
function preview(value: unknown) {
  return { ...parseReconciliation(value), preview_token: hash(object(value).preview_token) }
}
function receipt(value: unknown) {
  const row = object(value)
  if (row.kind !== "paypal_reconcile") throw new ContractError()
  return { operation_id: operationId(row.operation_id), kind: "paypal_reconcile" as const,
    payload_hash: hash(row.payload_hash), result: parseReconciliation(row.result) }
}
export type ReconciliationPreview = ReturnType<typeof preview>
export type ReconciliationReceipt = ReturnType<typeof receipt>
export type ReconciliationRow = ReturnType<typeof transaction>
export type ReconciliationPayload = { bank_id: number; include_manual: boolean; remember: boolean;
  preview_token: string; operation_id: string; confirm: true }
export function receiptMatches(saved: ReconciliationReceipt, expected: ReconciliationPreview, payload: ReconciliationPayload, digest: string) {
  return saved.operation_id === payload.operation_id && saved.payload_hash === digest &&
    canonicalPayload(saved.result) === canonicalPayload(parseReconciliation(expected))
}
export function createReconciliationClient(options: { fetcher?: typeof fetch; timeoutMs?: number } = {}) {
  const transport = createApiTransport({ fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? 15000 })
  return {
    inventory: (offset: number, workspace: string, snapshot?: string) =>
      transport.get(`/api/paypal/reconciliation?offset=${offset}&limit=20${snapshot ? `&snapshot_id=${encodeURIComponent(snapshot)}` : ""}`, value => {
        const row = object(value), items = array(row.items, value => {
          const item = object(value)
          return { bank: transaction(item.bank), reason: text(item.reason), eligible: bool(item.eligible) }
        }), total = nonnegative(row.total)
        if (row.workspace_id !== workspace || row.offset !== offset || row.limit !== 20 ||
            items.length !== Math.max(0, Math.min(20, total - offset)) ||
            new Set(items.map(item => item.bank.id)).size !== items.length) throw new ContractError()
        const snapshot_id = hash(row.snapshot_id)
        if (snapshot && snapshot_id !== snapshot) throw new ContractError()
        return { workspace_id: workspace, snapshot_id, offset, total, items }
      }),
    preview: (bank_id: number, include_manual: boolean, remember: boolean, workspace: string) =>
      transport.post("/api/paypal/reconciliation/preview", value => {
        const row = object(value)
        if (row.blocked === true) {
          const reason = text(row.reason)
          if (row.bank_id !== bank_id || row.include_manual !== include_manual || row.remember !== remember ||
              row.workspace_id !== workspace || !reason || reason.length > 500) throw new ContractError()
          return { blocked: true as const, reason }
        }
        const result = preview(value)
        if (result.bank.id !== bank_id || result.include_manual !== include_manual ||
            result.remember !== remember || result.workspace_id !== workspace) throw new ContractError()
        return result
      }, { bank_id, include_manual, remember }),
    apply: async (expected: ReconciliationPreview, payload: ReconciliationPayload) => {
      operationId(payload.operation_id)
      if (payload.bank_id !== expected.bank.id || payload.include_manual !== expected.include_manual ||
          payload.remember !== expected.remember || payload.preview_token !== expected.preview_token ||
          payload.confirm !== true) throw new ContractError()
      const digest = await payloadHash(payload)
      return transport.post("/api/paypal/reconciliation", value => {
        const row = object(value), saved = receipt(row.receipt)
        if (!receiptMatches(saved, expected, payload, digest) ||
            canonicalPayload(parseReconciliation(row.result)) !== canonicalPayload(saved.result)) throw new ContractError()
        return saved
      }, payload)
    },
    operation: (id: string, workspace: string) => {
      operationId(id)
      return transport.get(`/api/paypal/reconciliation/operations?operation_id=${id}`, value => {
        const row = object(value)
        if (row.workspace_id !== workspace) throw new ContractError()
        if (row.status === "absent" && row.receipt === null) return { status: "absent" as const }
        if (row.status !== "saved") throw new ContractError()
        const saved = receipt(row.receipt)
        if (saved.operation_id !== id) throw new ContractError()
        return { status: "saved" as const, receipt: saved }
      })
    },
  }
}
