import { createApiTransport } from "./transport.ts"
import { ContractError } from "./contract.ts"
import { month, parseContributions, parseDashboard, sameScope, type ContributionFilter, type ReportScope } from "./dashboard.ts"

export function createDashboardClient(options: { fetcher?: typeof fetch; timeoutMs?: number } = {}) {
  const transport = createApiTransport({ fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? 15000 })
  return {
    dashboard: (scope: ReportScope) => {
      month(scope.month)
      const query = new URLSearchParams({ month: scope.month, all: scope.include_irregular ? "1" : "0", basis: scope.basis })
      return transport.get(`/api/dashboard?${query}`, value => {
        const result = parseDashboard(value)
        if (!sameScope(scope, result.scope)) throw new ContractError()
        return result
      })
    },
    contributions: (scope: ReportScope, snapshot: string, filter: ContributionFilter, offset = 0) => {
      const query = new URLSearchParams({ month: scope.month, basis: scope.basis,
        regularity: scope.include_irregular ? "all" : "regular", snapshot_id: snapshot,
        offset: String(offset), limit: "20", ...filter })
      return transport.get(`/api/dashboard/transactions?${query}`, value => {
        const result = parseContributions(value)
        if (result.snapshot_id !== snapshot || result.scope.month !== scope.month || result.scope.basis !== scope.basis ||
            result.scope.regularity !== (scope.include_irregular ? "all" : "regular") ||
            result.scope.category !== (filter.category ?? null) || result.scope.merchant !== (filter.merchant ?? null) ||
            result.offset !== offset || result.limit !== 20 ||
            result.items.some(row => row.report_month !== scope.month)) throw new ContractError()
        return result
      })
    },
  }
}
