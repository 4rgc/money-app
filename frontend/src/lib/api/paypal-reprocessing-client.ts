import { array, ContractError, object, text } from "./contract.ts"
import { nonnegative, opaque } from "./dashboard.ts"
import { operationId } from "./accounts.ts"
import { canonicalPayload, payloadHash } from "./planning.ts"
import { createApiTransport } from "./transport.ts"

function hash(value: unknown) {
  const result = text(value)
  if (!/^[a-f0-9]{64}$/.test(result)) throw new ContractError()
  return result
}
function scope(value: unknown) {
  const ids = array(value, hash)
  if (!ids.length || ids.length > 100 || new Set(ids).size !== ids.length) throw new ContractError()
  return ids
}
export function parseReprocessing(value: unknown) {
  const item = object(value), group_ids = scope(item.group_ids)
  const processed = nonnegative(item.processed), unchanged = nonnegative(item.unchanged),
    resolved = nonnegative(item.resolved), remaining = nonnegative(item.remaining), created_transactions = nonnegative(item.created_transactions)
  if (processed + unchanged !== group_ids.length || resolved > processed || remaining > group_ids.length ||
      resolved + remaining > group_ids.length || created_transactions > processed) throw new ContractError()
  return { workspace_id: opaque(item.workspace_id), group_ids, interpretation_version: opaque(item.interpretation_version),
    processed, unchanged, resolved, remaining, created_transactions }
}
function parsePreview(value: unknown) {
  return { ...parseReprocessing(value), preview_token: hash(object(value).preview_token) }
}
function parseReceipt(value: unknown) {
  const item = object(value)
  if (item.kind !== "paypal_reprocess") throw new ContractError()
  return { operation_id: operationId(item.operation_id), kind: "paypal_reprocess" as const,
    payload_hash: hash(item.payload_hash), result: parseReprocessing(item.result) }
}
export type ReprocessingResult = ReturnType<typeof parseReprocessing>
export type ReprocessingPreview = ReturnType<typeof parsePreview>
export type ReprocessingReceipt = ReturnType<typeof parseReceipt>
export type ReprocessingPayload = { group_ids: string[]; interpretation_version: string; preview_token: string; operation_id: string; confirm: true }
export function reprocessingReceiptMatches(receipt: ReprocessingReceipt, preview: ReprocessingPreview, payload: ReprocessingPayload, digest: string) {
  return receipt.operation_id === payload.operation_id && receipt.payload_hash === digest &&
    receipt.kind === "paypal_reprocess" && receipt.result.workspace_id === preview.workspace_id &&
    receipt.result.interpretation_version === payload.interpretation_version &&
    canonicalPayload(receipt.result.group_ids) === canonicalPayload(payload.group_ids)
}
export function createPayPalReprocessingClient(options: { fetcher?: typeof fetch; timeoutMs?: number } = {}) {
  const transport = createApiTransport({ fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? 15000 })
  return {
    preview: (group_ids: string[], workspace: string) => {
      scope(group_ids); opaque(workspace)
      return transport.post("/api/paypal/reprocess/preview", value => {
        const preview = parsePreview(value)
        if (preview.workspace_id !== workspace ||
            canonicalPayload(preview.group_ids) !== canonicalPayload([...group_ids].sort())) throw new ContractError()
        return preview
      }, { group_ids })
    },
    apply: async (preview: ReprocessingPreview, payload: ReprocessingPayload) => {
      scope(payload.group_ids); operationId(payload.operation_id); hash(payload.preview_token)
      if (payload.confirm !== true || payload.preview_token !== preview.preview_token ||
          payload.interpretation_version !== preview.interpretation_version ||
          canonicalPayload(payload.group_ids) !== canonicalPayload(preview.group_ids)) throw new ContractError()
      const digest = await payloadHash(payload)
      return transport.post("/api/paypal/reprocess", value => {
        const item = object(value), receipt = parseReceipt(item.receipt), result = parseReprocessing(item.result)
        if (!reprocessingReceiptMatches(receipt, preview, payload, digest) ||
            canonicalPayload(result) !== canonicalPayload(receipt.result)) throw new ContractError()
        return receipt
      }, payload)
    },
    operation: (identifier: string) => {
      operationId(identifier)
      return transport.get(`/api/planning/operations?operation_id=${identifier}`, value => {
        const item = object(value)
        if (item.status === "absent" && item.receipt === null) return { status: "absent" as const }
        if (item.status !== "saved") throw new ContractError()
        const receipt = parseReceipt(item.receipt)
        if (receipt.operation_id !== identifier) throw new ContractError()
        return { status: "saved" as const, receipt }
      })
    },
  }
}
