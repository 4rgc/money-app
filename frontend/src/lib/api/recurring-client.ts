import { createApiTransport } from "./transport.ts"
import { ContractError, object } from "./contract.ts"
import { month } from "./dashboard.ts"
import { canonicalPayload, parseReceipt, payloadHash } from "./planning.ts"
import { obligationMatches, parseObligation, parseRecurring, type RecurringPayload } from "./recurring.ts"
import { operationId } from "./accounts.ts"
export type RecurringReadOptions = { horizon?: number; fromDate?: string; upcomingOffset?: number; upcomingLimit?: number
  entityOffset?: number; entityLimit?: number; candidateOffset?: number; candidateLimit?: number }

export function createRecurringClient(options: { fetcher?: typeof fetch; timeoutMs?: number } = {}) {
  const transport = createApiTransport({ fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? 15000 })
  return {
    recurring: (selected: string, options: RecurringReadOptions = {}) => {
      month(selected)
      if (options.horizon !== undefined && (!Number.isSafeInteger(options.horizon) || options.horizon < 1 || options.horizon > 24)) throw new ContractError()
      const query = new URLSearchParams({ month: selected })
      const params = { horizon_months: options.horizon, from_date: options.fromDate, upcoming_offset: options.upcomingOffset,
        upcoming_limit: options.upcomingLimit, entity_offset: options.entityOffset, entity_limit: options.entityLimit,
        candidate_offset: options.candidateOffset, candidate_limit: options.candidateLimit }
      for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, String(value))
      return transport.get(`/api/recurring?${query}`, value => {
        const result = parseRecurring(value)
        if (result.month !== selected || (options.horizon !== undefined && result.horizon_months !== options.horizon)) throw new ContractError()
        if (options.fromDate !== undefined && result.upcoming_scope?.from_date !== options.fromDate) throw new ContractError()
        for (const [offset, limit, page] of [
          [options.upcomingOffset, options.upcomingLimit, result.upcoming_scope],
          [options.entityOffset, options.entityLimit, result.entity_pagination],
          [options.candidateOffset, options.candidateLimit, result.candidate_pagination],
        ] as const) {
          if ((offset !== undefined && page?.offset !== offset) || (limit !== undefined && page?.limit !== limit)) throw new ContractError()
        }
        if (result.upcoming_scope && (result.upcoming_estimates.length > result.upcoming_scope.limit ||
            result.upcoming_estimates.some(row => row.date < result.upcoming_scope!.from_date || row.date > result.upcoming_scope!.to_date))) throw new ContractError()
        return result
      })
    },
    saveRecurring: async (payload: RecurringPayload) => {
      operationId(payload.operation_id)
      const hash = await payloadHash(payload)
      return transport.post("/api/recurring", value => {
        const response = object(value), receipt = parseReceipt(response.receipt), obligation = parseObligation(response.result)
        if (receipt.operation_id !== payload.operation_id || receipt.kind !== "recurring" || receipt.payload_hash !== hash ||
            canonicalPayload(response.result) !== canonicalPayload(receipt.result) ||
            !obligationMatches(obligation, payload)) throw new ContractError()
        return { obligation, receipt }
      }, payload)
    },
  }
}
