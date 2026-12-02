import { array, bool, ContractError, integer, nullable, object, oneOf, positiveId, text } from "./contract.ts"
import { operationId } from "./accounts.ts"
import { canonicalPayload } from "./planning.ts"
import { opaque } from "./dashboard.ts"

export const currencies = ["CAD", "USD", "EUR", "JPY", "GBP"] as const
export const roundings = ["half_up", "half_even", "down"] as const
export type Currency = (typeof currencies)[number]
export type Rounding = (typeof roundings)[number]
export const currencyPrecision: Record<Currency, number> = { CAD: 2, USD: 2, EUR: 2, GBP: 2, JPY: 0 }
const RATE_DIRECTION = "purchase_to_billing"
const RATE_DATE_POLICY = "purchase_date_preceding_business_day"
const FEE_DENOMINATOR = 1_000_000

export function isoDay(value: unknown): string {
  const result = text(value)
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(result)
  if (!match) throw new ContractError()
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  if (parsed.toISOString().slice(0, 10) !== result) throw new ContractError()
  return result
}

/** Ten-thousandths of a percent, so 2.5 becomes 25000. Rejects more than four decimals. */
export function percentToNumerator(value: string): number {
  const match = /^(\d{1,3})(?:\.(\d{1,4}))?$/.exec(value)
  if (!match) throw new ContractError()
  const numerator = Number(match[1]) * 10_000 + Number((match[2] ?? "").padEnd(4, "0"))
  if (numerator > 1_000_000) throw new ContractError()
  return numerator
}

function scaledDecimal(value: number, scale: number): string {
  const digits = String(value).padStart(scale + 1, "0")
  const whole = digits.slice(0, digits.length - scale)
  const fraction = digits.slice(digits.length - scale).replace(/0+$/, "")
  return fraction ? `${whole}.${fraction}` : whole
}

export function parseRule(value: unknown) {
  const item = object(value)
  const rule = {
    rule_id: positiveId(item.rule_id), revision: positiveId(item.revision),
    effective_from: isoDay(item.effective_from), effective_to: nullable(item.effective_to, isoDay),
    billing_currency: oneOf(item.billing_currency, currencies),
    rate_source: oneOf(item.rate_source, ["bank-of-canada"] as const),
    rate_direction: oneOf(item.rate_direction, [RATE_DIRECTION] as const),
    rate_date_policy: oneOf(item.rate_date_policy, [RATE_DATE_POLICY] as const),
    fee_percent: text(item.fee_percent), fee_numerator: integer(item.fee_numerator),
    fee_denominator: integer(item.fee_denominator), fee_multiplier: text(item.fee_multiplier),
    rounding: oneOf(item.rounding, roundings), enabled: bool(item.enabled), created_at: opaque(item.created_at),
  }
  if (rule.effective_to !== null && rule.effective_to < rule.effective_from) throw new ContractError()
  if (rule.fee_denominator !== FEE_DENOMINATOR || rule.fee_numerator < 0 || rule.fee_numerator > 1_000_000 ||
      percentToNumerator(rule.fee_percent) !== rule.fee_numerator ||
      rule.fee_multiplier !== scaledDecimal(FEE_DENOMINATOR + rule.fee_numerator, 6)) throw new ContractError()
  return rule
}
export type Rule = ReturnType<typeof parseRule>

function distinct(rules: Rule[]) {
  if (new Set(rules.map(rule => `${rule.rule_id}:${rule.revision}`)).size !== rules.length) throw new ContractError()
}
export function parseRulesRead(value: unknown) {
  const item = object(value)
  const rules = array(item.rules, parseRule)
  const history = nullable(item.history, entries => array(entries, parseRule))
  distinct(rules)
  if (new Set(rules.map(rule => rule.rule_id)).size !== rules.length) throw new ContractError()
  if (history) {
    distinct(history)
    for (const rule of rules) {
      const same = history.find(entry => entry.rule_id === rule.rule_id && entry.revision === rule.revision)
      if (!same || canonicalPayload(same) !== canonicalPayload(rule)) throw new ContractError()
      if (history.some(entry => entry.rule_id === rule.rule_id && entry.revision > rule.revision)) throw new ContractError()
    }
  }
  const supportedCurrencies = array(item.supported_currencies, entry => oneOf(entry, currencies))
  const supportedRoundings = array(item.supported_roundings, entry => oneOf(entry, roundings))
  if (canonicalPayload(supportedCurrencies) !== canonicalPayload([...currencies]) ||
      canonicalPayload(supportedRoundings) !== canonicalPayload([...roundings])) throw new ContractError()
  const name = text(item.account_name)
  if (!name) throw new ContractError()
  return {
    account_id: positiveId(item.account_id), account_name: name, rules, history,
    rate_source: oneOf(item.rate_source, ["bank-of-canada"] as const),
    rate_direction: oneOf(item.rate_direction, [RATE_DIRECTION] as const),
    rate_date_policy: oneOf(item.rate_date_policy, [RATE_DATE_POLICY] as const),
  }
}
export type RulesRead = ReturnType<typeof parseRulesRead>

export type RulePayload = {
  account_id: number; rule_id: number | null; expected_revision: number; operation_id: string
  effective_from: string; effective_to: string | null; billing_currency: Currency
  fee_percent: string; rounding: Rounding; enabled: boolean
}
export function validateRulePayload(payload: RulePayload) {
  positiveId(payload.account_id)
  if (payload.rule_id !== null) positiveId(payload.rule_id)
  if (integer(payload.expected_revision) < 0 || (payload.rule_id === null) !== (payload.expected_revision === 0)) throw new ContractError()
  operationId(payload.operation_id)
  const from = isoDay(payload.effective_from)
  if (payload.effective_to !== null && isoDay(payload.effective_to) < from) throw new ContractError()
  oneOf(payload.billing_currency, currencies)
  oneOf(payload.rounding, roundings)
  percentToNumerator(payload.fee_percent)
  bool(payload.enabled)
}
export function ruleMatches(rule: Rule, payload: RulePayload) {
  return rule.revision === payload.expected_revision + 1 &&
    (payload.rule_id === null || rule.rule_id === payload.rule_id) &&
    rule.effective_from === payload.effective_from && rule.effective_to === payload.effective_to &&
    rule.billing_currency === payload.billing_currency && rule.rounding === payload.rounding &&
    rule.enabled === payload.enabled && rule.fee_numerator === percentToNumerator(payload.fee_percent)
}

export function parseRuleReceipt(value: unknown) {
  const item = object(value)
  const hash = opaque(item.payload_hash)
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new ContractError()
  return { operation_id: operationId(item.operation_id), kind: oneOf(item.kind, ["conversion_rule"] as const),
    payload_hash: hash, result: parseRule(item.result) }
}
export function parseRuleSave(value: unknown) {
  const item = object(value)
  const result = parseRule(item.result), receipt = parseRuleReceipt(item.receipt)
  if (canonicalPayload(result) !== canonicalPayload(receipt.result)) throw new ContractError()
  return { result, receipt }
}
export function parseRuleOperation(value: unknown) {
  const item = object(value), status = oneOf(item.status, ["saved", "absent"] as const)
  if (status === "absent") {
    if (item.receipt !== null) throw new ContractError()
    return { status, receipt: null }
  }
  return { status, receipt: parseRuleReceipt(item.receipt) }
}

export const expectedMethods = ["same_currency", "account_rule", "paypal_conversion"] as const
export function parseExpectedCharge(value: unknown) {
  const item = object(value)
  const status = oneOf(item.status, ["available", "unavailable"] as const)
  const charge = {
    status, reason: nullable(item.reason, text), account_id: positiveId(item.account_id),
    expected_currency: nullable(item.expected_currency, entry => oneOf(entry, currencies)),
    expected_amount_minor: nullable(item.expected_amount_minor, integer),
    method: nullable(item.method, entry => oneOf(entry, expectedMethods)),
    rule_id: nullable(item.rule_id, positiveId), rule_revision: nullable(item.rule_revision, positiveId),
    rate_requested_date: nullable(item.rate_requested_date, isoDay), rate_date: nullable(item.rate_date, isoDay),
    used_preceding_business_day: bool(item.used_preceding_business_day),
    rate_numerator: nullable(item.rate_numerator, text), rate_denominator: nullable(item.rate_denominator, text),
    fee_multiplier: nullable(item.fee_multiplier, text), fee_applied: bool(item.fee_applied),
    rounding: nullable(item.rounding, entry => oneOf(entry, roundings)),
  }
  if (status === "available") {
    if (charge.expected_amount_minor === null || charge.expected_amount_minor === 0 || !charge.expected_currency ||
        !charge.method || charge.reason !== null) throw new ContractError()
  } else if (charge.expected_amount_minor !== null || charge.method !== null || !charge.reason) throw new ContractError()
  if (charge.rate_date && (!charge.rate_requested_date || charge.rate_date > charge.rate_requested_date)) throw new ContractError()
  if (charge.used_preceding_business_day && (!charge.rate_date || charge.rate_date === charge.rate_requested_date)) throw new ContractError()
  return charge
}
export type ExpectedCharge = ReturnType<typeof parseExpectedCharge>

export function parseRateStatus(value: unknown) {
  const item = object(value)
  const status = {
    provider: oneOf(item.provider, ["bank-of-canada"] as const), available: bool(item.available),
    batch_id: nullable(item.batch_id, opaque), retrieved_at: nullable(item.retrieved_at, opaque),
    observation_count: integer(item.observation_count),
    first_date: nullable(item.first_date, isoDay), last_date: nullable(item.last_date, isoDay),
    history_start: isoDay(item.history_start),
    holidays_available: bool(item.holidays_available), holidays_retrieved_at: nullable(item.holidays_retrieved_at, opaque),
    holiday_count: integer(item.holiday_count),
    holiday_first_date: nullable(item.holiday_first_date, isoDay), holiday_last_date: nullable(item.holiday_last_date, isoDay),
    holiday_error: nullable(item.holiday_error, text),
  }
  if (status.observation_count < 0 || status.holiday_count < 0) throw new ContractError()
  if (status.available ? status.batch_id === null || status.retrieved_at === null : status.batch_id !== null)
    throw new ContractError()
  if (status.observation_count > 0 && (!status.first_date || !status.last_date || status.first_date > status.last_date)) throw new ContractError()
  if (status.holidays_available !== (status.holidays_retrieved_at !== null) || status.holidays_available !== (status.holiday_count > 0)
      || (status.holiday_count > 0) !== (status.holiday_first_date !== null && status.holiday_last_date !== null)
      || (status.holiday_first_date ?? "") > (status.holiday_last_date ?? "")) throw new ContractError()
  return status
}
export type RateStatus = ReturnType<typeof parseRateStatus>

function parseRefreshOutcome(value: unknown) {
  const item = object(value)
  const outcome = { refreshed: bool(item.refreshed), changed: bool(item.changed),
    error: nullable(item.error, text), checked_at: nullable(item.checked_at, opaque) }
  if (outcome.refreshed ? outcome.error !== null || outcome.checked_at === null
      : outcome.error === null || outcome.changed || outcome.checked_at !== null) throw new ContractError()
  return outcome
}

export function parseRateRefresh(value: unknown) {
  const item = object(value)
  const refresh = { ...parseRefreshOutcome(item), holidays: parseRefreshOutcome(item.holidays), cache: parseRateStatus(item.cache) }
  if (refresh.holidays.error !== refresh.cache.holiday_error) throw new ContractError()
  return refresh
}
export type RateRefresh = ReturnType<typeof parseRateRefresh>
