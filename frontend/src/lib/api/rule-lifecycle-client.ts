import { ContractError, object, oneOf } from "./contract.ts"
import { nonnegative } from "./dashboard.ts"
import { createApiTransport } from "./transport.ts"
import { payloadHash } from "./planning.ts"
import { operationId } from "./accounts.ts"
import { deleteReceiptMatches, fingerprint, parseDeletePreview, parseDeleteReceipt, parseRuleTransactions, validateRuleScope,
  type DeletePayload, type RuleScope, type RuleView } from "./rule-lifecycle.ts"

export function createRuleLifecycleClient(options: { fetcher?: typeof fetch; timeoutMs?: number } = {}) {
  const transport = createApiTransport({ fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? 15000 })
  const prefix = (scope: RuleScope) => scope.rule_kind === "category" ? "/api/categorization/rules" : "/api/transaction-type-rules"
  return {
    transactions: (scope: RuleScope, view: RuleView, offset: number, snapshot?: string) => {
      validateRuleScope(scope)
      oneOf(view, ["applied", "matches"] as const)
      if (nonnegative(offset) > 1_000_000) throw new ContractError()
      if (snapshot !== undefined) fingerprint(snapshot)
      const query = new URLSearchParams({ source: scope.source, rule_id: String(scope.rule_id), revision: String(scope.revision), view, offset: String(offset), limit: "20",
        ...(snapshot ? { snapshot_id: snapshot } : {}) })
      return transport.get(`${prefix(scope)}/transactions?${query}`, value => {
        const page = parseRuleTransactions(value)
        if (page.source !== scope.source || page.rule_kind !== scope.rule_kind || page.rule_id !== scope.rule_id || page.revision !== scope.revision ||
            page.view !== view || page.offset !== offset || page.limit !== 20 || (snapshot && page.snapshot_id !== snapshot) ||
            (scope.source === "samples" && page.source_hash !== scope.source_hash)) throw new ContractError()
        return page
      })
    },
    preview: (scope: RuleScope) => {
      validateRuleScope(scope)
      return transport.post(`${prefix(scope)}/preview`, value => parseDeletePreview(value, scope),
        { rule_id: scope.rule_id, revision: scope.revision, action: "delete", ...(scope.rule_kind === "category" ? { source: scope.source } : {}) })
    },
    remove: async (scope: RuleScope, payload: DeletePayload) => {
      validateRuleScope(scope); operationId(payload.operation_id)
      if (payload.rule_id !== scope.rule_id || payload.revision !== scope.revision || payload.action !== "delete" ||
          (scope.rule_kind === "category" ? payload.source !== scope.source : payload.source !== undefined)) throw new ContractError()
      const hash = await payloadHash(payload)
      return transport.post(`${prefix(scope)}/update`, value => {
        const receipt = parseDeleteReceipt(object(value).receipt)
        if (!deleteReceiptMatches(receipt, scope, payload, hash)) throw new ContractError()
        return receipt
      }, payload)
    },
    operation: (identifier: string) => {
      operationId(identifier)
      return transport.get(`/api/planning/operations?operation_id=${identifier}`, value => {
        const item = object(value)
        if (item.status === "absent" && item.receipt === null) return { status: "absent" as const }
        if (item.status !== "saved") throw new ContractError()
        const receipt = parseDeleteReceipt(item.receipt)
        if (receipt.operation_id !== identifier) throw new ContractError()
        return { status: "saved" as const, receipt }
      })
    },
  }
}
