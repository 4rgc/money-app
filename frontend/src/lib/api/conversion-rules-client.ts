import { createApiTransport } from "./transport.ts"
import { ContractError, positiveId } from "./contract.ts"
import { operationId } from "./accounts.ts"
import { payloadHash } from "./planning.ts"
import {
  currencies, currencyPrecision, isoDay, parseExpectedCharge, parseRateRefresh, parseRateStatus, parseRuleOperation,
  parseRuleSave, parseRulesRead, ruleMatches, validateRulePayload, type Currency, type RulePayload,
} from "./conversion-rules.ts"

export type ExpectedChargeQuery = { account_id: number; date: string; currency: Currency; amount_minor: number }

export function createConversionRulesClient(options: { fetcher?: typeof fetch; timeoutMs?: number } = {}) {
  const transport = createApiTransport({ fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? 15000 })
  return {
    rules: (accountId: number) => {
      positiveId(accountId)
      return transport.get(`/api/accounts/conversion-rules?account_id=${accountId}&include_history=1`, value => {
        const read = parseRulesRead(value)
        if (read.account_id !== accountId) throw new ContractError()
        return read
      })
    },
    saveRule: async (payload: RulePayload) => {
      validateRulePayload(payload)
      const hash = await payloadHash(payload)
      return transport.post("/api/accounts/conversion-rules", value => {
        const saved = parseRuleSave(value)
        if (saved.receipt.operation_id !== payload.operation_id || saved.receipt.payload_hash !== hash ||
            !ruleMatches(saved.result, payload)) throw new ContractError()
        return saved
      }, payload)
    },
    ruleOperation: (identifier: string) => {
      operationId(identifier)
      return transport.get(`/api/planning/operations?operation_id=${identifier}`, value => {
        const operation = parseRuleOperation(value)
        if (operation.receipt && operation.receipt.operation_id !== identifier) throw new ContractError()
        return operation
      })
    },
    expectedCharge: (query: ExpectedChargeQuery) => {
      positiveId(query.account_id)
      isoDay(query.date)
      if (!currencies.includes(query.currency) || !Number.isSafeInteger(query.amount_minor) || query.amount_minor === 0)
        throw new ContractError()
      const path = `/api/accounts/expected-charge?account_id=${query.account_id}&date=${query.date}` +
        `&currency=${query.currency}&amount_minor=${query.amount_minor}&precision=${currencyPrecision[query.currency]}`
      return transport.get(path, value => {
        const charge = parseExpectedCharge(value)
        if (charge.account_id !== query.account_id) throw new ContractError()
        return charge
      })
    },
    rateStatus: () => transport.get("/api/exchange-rates/status", parseRateStatus),
    refreshRates: () => transport.post("/api/exchange-rates/refresh", parseRateRefresh, {}),
  }
}
export type ConversionRulesClient = ReturnType<typeof createConversionRulesClient>
