import { createApiTransport } from "./transport.ts"
import { ContractError, object } from "./contract.ts"
import { month } from "./dashboard.ts"
import { parseBudget, parseOperation, parseReceipt, payloadHash, receiptMatches, validateBudgetPayload, type BudgetPayload } from "./planning.ts"
import { operationId } from "./accounts.ts"

export function createPlanningClient(options: { fetcher?: typeof fetch; timeoutMs?: number } = {}) {
  const transport = createApiTransport({ fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? 15000 })
  return {
    budget: (selected: string) => {
      month(selected)
      return transport.get(`/api/budgets?month=${selected}`, value => {
        const budget = parseBudget(value)
        if (budget.month !== selected) throw new ContractError()
        return budget
      })
    },
    saveBudget: async (payload: BudgetPayload) => {
      validateBudgetPayload(payload)
      const hash = await payloadHash(payload)
      return transport.post("/api/budgets", value => {
        const response = object(value), receipt = parseReceipt(response.receipt), budget = parseBudget(response.result)
        if (!receiptMatches(receipt, payload, hash) ||
            JSON.stringify(budget) !== JSON.stringify(parseBudget(receipt.result))) throw new ContractError()
        return { budget, receipt }
      }, payload)
    },
    operation: (identifier: string) => {
      operationId(identifier)
      return transport.get(`/api/planning/operations?operation_id=${identifier}`, value => {
        const result = parseOperation(value)
        if (result.receipt && result.receipt.operation_id !== identifier) throw new ContractError()
        return result
      })
    },
  }
}
