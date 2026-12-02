import { ContractError, object } from "./contract.ts"
import { operationId } from "./accounts.ts"
import { canonicalPayload, payloadHash } from "./planning.ts"
import { createApiTransport } from "./transport.ts"
import {
  categoryReceiptMatches, hash64, matchReceiptMatches, parseCandidates, parseCategoryReceipt, parseCategoryResult,
  parseMatchPreview, parseMatchReceipt, parseNativePurchases, previewAnswersSelection, type CategoryPayload, type MatchFields,
  type MatchPayload, type MatchPreview, type PurchaseFilter,
} from "./currency-matching.ts"

export const candidatePageSize = 20
export const purchasePageSize = 20

export function createCurrencyMatchingClient(options: { fetcher?: typeof fetch; timeoutMs?: number } = {}) {
  const transport = createApiTransport({ fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? 15000 })
  return {
    purchases: (state: PurchaseFilter, offset: number, workspace: string | null, limit = purchasePageSize) =>
      transport.get(`/api/paypal/native-purchases?state=${state}&offset=${offset}&limit=${limit}`, value => {
        const page = parseNativePurchases(value)
        if (page.state !== state || page.offset !== offset || page.limit !== limit || (workspace && page.workspace_id !== workspace))
          throw new ContractError()
        return page
      }),
    candidates: (group_id: string, event_key: string, offset: number, snapshot?: string) => {
      hash64(group_id); hash64(event_key)
      return transport.get(`/api/paypal/currency-candidates?group_id=${group_id}&event_key=${event_key}&offset=${offset}` +
        `&limit=${candidatePageSize}${snapshot ? `&snapshot_id=${snapshot}` : ""}`, value => {
        const page = parseCandidates(value)
        if (page.purchase.group_id !== group_id || page.purchase.event_key !== event_key || page.offset !== offset ||
            page.limit !== candidatePageSize || (snapshot && page.snapshot_id !== snapshot)) throw new ContractError()
        return page
      })
    },
    preview: (fields: MatchFields, workspace: string) =>
      transport.post("/api/paypal/currency-match/preview", value => {
        const row = object(value)
        if (row.blocked === true) {
          const reason = typeof row.reason === "string" ? row.reason : ""
          if (!reason || reason.length > 500 || row.group_id !== fields.group_id || row.event_key !== fields.event_key ||
              row.workspace_id !== workspace) throw new ContractError()
          return { blocked: true as const, reason }
        }
        const preview = parseMatchPreview(value)
        if (!previewAnswersSelection(preview, fields, workspace)) throw new ContractError()
        return preview
      }, { ...fields }),
    apply: async (preview: MatchPreview, payload: MatchPayload) => {
      operationId(payload.operation_id)
      if (payload.confirm !== true || payload.preview_token !== preview.preview_token ||
          !previewAnswersSelection(preview, payload, preview.workspace_id)) throw new ContractError()
      const digest = await payloadHash(payload)
      return transport.post("/api/paypal/currency-match", value => {
        const row = object(value), receipt = parseMatchReceipt(row.receipt)
        if (!matchReceiptMatches(receipt, preview, payload, digest)) throw new ContractError()
        return receipt
      }, { ...payload })
    },
    operation: (identifier: string, workspace: string) => {
      operationId(identifier)
      return transport.get(`/api/paypal/currency-match/operations?operation_id=${identifier}`, value => {
        const row = object(value)
        if (row.workspace_id !== workspace) throw new ContractError()
        if (row.status === "absent" && row.receipt === null) return { status: "absent" as const }
        if (row.status !== "saved") throw new ContractError()
        const receipt = parseMatchReceipt(row.receipt)
        if (receipt.operation_id !== identifier) throw new ContractError()
        return { status: "saved" as const, receipt }
      })
    },
    saveCategory: async (payload: CategoryPayload, workspace: string) => {
      operationId(payload.operation_id)
      const digest = await payloadHash(payload)
      return transport.post("/api/paypal/native-purchases/category", value => {
        const row = object(value), receipt = parseCategoryReceipt(row.receipt)
        if (!categoryReceiptMatches(receipt, payload, digest, workspace) ||
            canonicalPayload(parseCategoryResult(row.result)) !== canonicalPayload(receipt.result)) throw new ContractError()
        return receipt
      }, { ...payload })
    },
    categoryOperation: (identifier: string, workspace: string) => {
      operationId(identifier)
      return transport.get(`/api/paypal/native-purchases/operations?operation_id=${identifier}`, value => {
        const row = object(value)
        if (row.workspace_id !== workspace) throw new ContractError()
        if (row.status === "absent" && row.receipt === null) return { status: "absent" as const }
        if (row.status !== "saved") throw new ContractError()
        const receipt = parseCategoryReceipt(row.receipt)
        if (receipt.operation_id !== identifier) throw new ContractError()
        return { status: "saved" as const, receipt }
      })
    },
  }
}
export type CurrencyMatchingClient = ReturnType<typeof createCurrencyMatchingClient>
