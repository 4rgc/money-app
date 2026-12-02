import { currencyPrecision, percentToNumerator, type Currency, type Rounding, type Rule, type RulePayload } from "../../lib/api/conversion-rules.ts"

export type Draft = {
  ruleId: number | null; baseRevision: number
  effective_from: string; effective_to: string; billing_currency: Currency
  fee_percent: string; rounding: Rounding; enabled: boolean
}

export const roundingLabels: Record<Rounding, string> = {
  half_up: "Round half up (0.5 cents rounds to the next cent)",
  half_even: "Round half to even (0.5 cents rounds to the even cent)",
  down: "Round down (drop the extra fraction of a cent)",
}
const roundingPhrase: Record<Rounding, string> = {
  half_up: "rounded half up", half_even: "rounded half to even", down: "rounded down",
}

export function newDraft(): Draft {
  return { ruleId: null, baseRevision: 0, effective_from: "", effective_to: "", billing_currency: "CAD",
    fee_percent: "", rounding: "half_up", enabled: true }
}
export function draftFromRule(rule: Rule): Draft {
  return { ruleId: rule.rule_id, baseRevision: rule.revision, effective_from: rule.effective_from,
    effective_to: rule.effective_to ?? "", billing_currency: rule.billing_currency,
    fee_percent: rule.fee_percent, rounding: rule.rounding, enabled: rule.enabled }
}
export function sameDraft(first: Draft, second: Draft) {
  return first.effective_from === second.effective_from && first.effective_to === second.effective_to &&
    first.billing_currency === second.billing_currency && first.fee_percent.trim() === second.fee_percent.trim() &&
    first.rounding === second.rounding && first.enabled === second.enabled
}
export function isDirty(draft: Draft, saved: Rule | undefined) {
  return !sameDraft(draft, saved ? draftFromRule(saved) : newDraft())
}

function validDay(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).toISOString().slice(0, 10) === value
}

/** Returns a sentence the person can act on, or null when the draft can be saved. */
export function draftProblem(draft: Draft): string | null {
  if (!draft.effective_from) return "Enter the first day this rule applies."
  if (!validDay(draft.effective_from)) return "The first day must be a real date."
  if (draft.effective_to && !validDay(draft.effective_to)) return "The last day must be a real date."
  if (draft.effective_to && draft.effective_to < draft.effective_from) return "The last day cannot be before the first day."
  const fee = draft.fee_percent.trim()
  if (!fee) return "Enter the conversion fee in percent. Enter 0 if the account charges none."
  try { percentToNumerator(fee) } catch {
    return "The fee must be a number from 0 to 100 with at most four decimals, such as 2.5."
  }
  return null
}

export function draftPayload(accountId: number, draft: Draft, operation_id: string): RulePayload {
  return { account_id: accountId, rule_id: draft.ruleId, expected_revision: draft.baseRevision, operation_id,
    effective_from: draft.effective_from, effective_to: draft.effective_to || null,
    billing_currency: draft.billing_currency, fee_percent: draft.fee_percent.trim(),
    rounding: draft.rounding, enabled: draft.enabled }
}

type RuleFields = { effective_from: string; effective_to: string | null; billing_currency: Currency
  fee_percent: string; rounding: Rounding; enabled: boolean }
export function period(rule: { effective_from: string; effective_to: string | null }) {
  return rule.effective_to ? `${rule.effective_from} to ${rule.effective_to}` : `${rule.effective_from} onward`
}
export function describeRule(account: string, rule: RuleFields) {
  const fee = Number(rule.fee_percent) === 0 ? "with no fee" : `plus a ${rule.fee_percent}% fee`
  const body = `${account} bills purchases in other currencies in ${rule.billing_currency}, using the Bank of Canada rate for the purchase date ${fee}, ${roundingPhrase[rule.rounding]}. ` +
    `Purchases already in ${rule.billing_currency} are not converted.`
  return rule.enabled ? body : `Turned off, so it is ignored. ${body}`
}

export function overlapping(rules: Rule[], draft: Draft): Rule | undefined {
  if (!draft.enabled || !draft.effective_from) return undefined
  const end = draft.effective_to || "9999-12-31"
  return rules.find(rule => rule.enabled && rule.rule_id !== draft.ruleId &&
    draft.effective_from <= (rule.effective_to ?? "9999-12-31") && rule.effective_from <= end)
}

export function parseAmount(value: string, currency: Currency): number | null {
  const places = currencyPrecision[currency]
  const match = new RegExp(`^(\\d{1,12})${places ? `(?:\\.(\\d{1,${places}}))?` : ""}$`).exec(value.trim())
  if (!match) return null
  const minor = Number(match[1]) * 10 ** places + Number((match[2] ?? "").padEnd(places, "0") || 0)
  return minor > 0 && Number.isSafeInteger(minor) ? minor : null
}
export function formatMinor(minor: number, currency: Currency) {
  const places = currencyPrecision[currency]
  const digits = String(Math.abs(minor)).padStart(places + 1, "0")
  const whole = digits.slice(0, digits.length - places).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  return `${currency} ${places ? `${whole}.${digits.slice(digits.length - places)}` : whole}`
}
export function rateText(numerator: string, denominator: string) {
  const top = BigInt(numerator), bottom = BigInt(denominator)
  if (bottom <= 0n || top <= 0n) return numerator
  const scaled = top * 10n ** 8n / bottom
  const digits = scaled.toString().padStart(9, "0")
  return `${digits.slice(0, -8)}.${digits.slice(-8)}`.replace(/\.?0+$/, "").replace(/^\./, "0.")
}

export function unavailableReason(reason: string, account: string, currency: Currency, date: string) {
  switch (reason) {
    case "no_rule": return `${account} has no turned-on rule covering ${date}. Save a rule that includes that day.`
    case "conflicting_rules": return `Two turned-on rules for ${account} cover ${date}. Turn one off or change its dates.`
    case "unsupported_currency": return `${currency} purchases cannot be converted.`
    case "unsupported_precision": return `${currency} amounts need ${currencyPrecision[currency]} decimal places.`
    case "conflicting_evidence": return "PayPal's own conversion records disagree, so no expected charge is shown."
    case "rate_no_cache": return "No Bank of Canada rates are stored on this computer. Refresh the rates below."
    case "rate_no_observation": return `No stored Bank of Canada rate covers ${date}. Refresh the rates below, or the date may be outside the published range.`
    case "rate_publication_gap": return `No stored Bank of Canada rate falls within 7 days before ${date}. Refresh the rates below.`
    case "rate_not_yet_published": return `The Bank of Canada has not published a rate for ${date} yet, and no listed holiday covers the days since the latest rate. Refresh the rates below.`
    case "rate_missing_series": return `The stored rates for ${date} do not include ${currency}. Refresh the rates below.`
    case "rounds_to_zero": return "This amount rounds to zero in the billing currency, so no charge is expected."
    case "amount_out_of_range": return "This amount is too large to calculate."
    default: return "The app could not work out an expected charge for these values."
  }
}
