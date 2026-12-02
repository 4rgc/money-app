import { currencyPrecision } from "../../../lib/api/conversion-rules.ts"
import type { CandidateItem, Candidates, Currency, MatchResult, NativePurchase } from "../../../lib/api/currency-matching.ts"

export function formatMinor(currency: Currency, minor: number): string {
  const precision = currencyPrecision[currency]
  const magnitude = Math.abs(minor) / 10 ** precision
  const digits = magnitude.toLocaleString("en-CA", { minimumFractionDigits: precision, maximumFractionDigits: precision })
  return `${currency} ${digits}`
}

export function formatDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number)
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  return `${names[month - 1]} ${date}, ${year}`
}

function plural(count: number, unit: string) {
  return `${count} ${unit}${count === 1 ? "" : "s"}`
}

export function durationText(seconds: number): string {
  if (seconds < 60) return plural(seconds, "second")
  if (seconds < 3600) return plural(Math.round(seconds / 60), "minute")
  if (seconds < 172800) {
    const hours = Math.floor(seconds / 3600), minutes = Math.round((seconds % 3600) / 60)
    return minutes ? `${plural(hours, "hour")} ${plural(minutes, "minute")}` : plural(hours, "hour")
  }
  return plural(Math.round(seconds / 86400), "day")
}

export function differenceText(currency: Currency, minor: number): string {
  if (currencyPrecision[currency] === 2 && minor < 100 && (currency === "CAD" || currency === "USD")) return `${minor}¢`
  return formatMinor(currency, minor)
}

export function timeText(item: CandidateItem): string {
  const { precision, seconds, days } = item.time_distance
  if (precision === "timestamp" && seconds !== null) {
    return seconds === 0 ? "Posted at the same moment as the purchase." : `Posted about ${durationText(seconds)} apart from the purchase.`
  }
  if (days === null) return "The time between them is unknown."
  return days === 0
    ? "Posted on the same day. One of the two records has no usable time of day, so only the date is compared."
    : `Posted ${plural(days, "calendar day")} apart. One of the two records has no usable time of day, so only the date is compared.`
}

export function valueText(item: CandidateItem): string {
  const expected = item.expected
  if (expected.status !== "available" || expected.expected_currency === null || expected.expected_amount_minor === null)
    return `No expected amount for ${item.account_name}: ${expectationReason(expected.reason)}.`
  const diff = item.value_difference_minor
  if (diff === null) return `Expected ${formatMinor(expected.expected_currency, expected.expected_amount_minor)}.`
  if (diff === 0) return `Exactly the expected ${formatMinor(expected.expected_currency, expected.expected_amount_minor)}.`
  const more = Math.abs(item.charge.amount_minor) > Math.abs(expected.expected_amount_minor)
  return `${differenceText(expected.expected_currency, diff)} ${more ? "more" : "less"} than the expected ${formatMinor(expected.expected_currency, expected.expected_amount_minor)}.`
}

export function expectationReason(reason: string | null): string {
  if (!reason) return "the calculation did not finish"
  if (reason === "no_rule") return "no foreign-currency rule is saved for this account on that date"
  if (reason === "conflicting_rules") return "two saved rules for this account disagree on that date"
  if (reason === "conflicting_evidence") return "PayPal's own conversion rows disagree with each other"
  if (reason === "rounds_to_zero") return "the amount rounds to zero"
  if (reason === "amount_out_of_range") return "the amount is too large to calculate"
  if (reason === "unsupported_currency" || reason === "unsupported_precision") return "this currency is not supported for the calculation"
  if (reason.startsWith("rate_")) return "no Bank of Canada rate is stored for that date"
  return "the calculation did not finish"
}

export function rateText(item: CandidateItem): string | null {
  const expected = item.expected
  if (expected.status !== "available") return null
  const parts: string[] = []
  if (expected.method === "paypal_conversion") parts.push("Uses the CAD amount PayPal itself converted, so no second fee is added")
  else if (expected.method === "same_currency") parts.push(`${item.account_name} bills in the purchase currency, so nothing is converted`)
  else if (expected.rule_id !== null) {
    parts.push(`Account rule ${expected.rule_id}, revision ${expected.rule_revision}`)
    if (expected.rate_date) {
      const fallback = expected.used_preceding_business_day && expected.rate_requested_date
        ? `, the last business day before ${formatDay(expected.rate_requested_date)}` : ""
      parts.push(`Bank of Canada rate from ${formatDay(expected.rate_date)}${fallback}`)
    }
    parts.push(expected.fee_applied ? "conversion fee included" : "no conversion fee")
  }
  return parts.length ? `${parts.join(". ")}.`.replace(/\. ([a-z])/g, (_, letter: string) => `, ${letter}`) : null
}

export function protectionText(code: string, accountName: string): string {
  switch (code) {
    case "manual_decision": return `You already made a decision on this ${accountName} charge. Choosing it needs your explicit consent.`
    case "linked_allocation": return `This ${accountName} charge is tied to a reimbursement. Resolve that record first. The preview will say if matching is blocked.`
    case "linked_recurrence": return `This ${accountName} charge is tied to a recurring payment. Resolve that record first. The preview will say if matching is blocked.`
    case "linked_transfer": return `This ${accountName} charge is part of a Transfer pair. Resolve that record first. The preview will say if matching is blocked.`
    case "transfer_intent": return `This ${accountName} charge is marked as a Transfer. Resolve that record first. The preview will say if matching is blocked.`
    default: return `This ${accountName} charge has a protected decision.`
  }
}
export const consentProtections = new Set(["manual_decision"])

export function limitText(item: CandidateItem): string {
  if (item.reasons.includes("unsupported_precision")) return "Outside automatic matching: this currency has no 50-cent limit."
  if (item.qualifies) {
    if (item.claimed_by.length) return "Within both limits, but another PayPal purchase also qualifies for it."
    if (item.protections.length) return "Within both limits, but a protected decision keeps it out of automatic matching."
    return "Within both automatic limits."
  }
  const out: string[] = []
  if (item.expected.status !== "available") out.push("no expected amount to compare")
  if (!item.within_time_limit) out.push(item.time_distance.precision === "timestamp" ? "more than 24 hours from the purchase" : "more than 1 calendar day from the purchase")
  if (item.expected.status === "available" && !item.within_value_limit) out.push("50 cents or more from the expected amount")
  return out.length ? `Outside automatic matching: ${out.join(" and ")}. You can still choose it.` : "Outside automatic matching."
}

export function chargeHeadline(item: CandidateItem): string {
  return `${item.account_name} charge of ${formatMinor(item.charge.currency, item.charge.amount_minor)} on ${formatDay(item.charge.source_date)}`
}

export function chargeName(item: Pick<CandidateItem, "account_name" | "charge">, description: string | null = item.charge.description): string {
  const base = `${item.account_name} ${formatMinor(item.charge.currency, item.charge.amount_minor)} on ${formatDay(item.charge.source_date)}`
  return description ? `${base}, ${description}` : base
}

export function incomingFundsText(): string {
  return `PayPal purchase incoming bank funds are PayPal's record of the money it received from your account or card to pay for this purchase. They are the other side of the same movement, not another purchase.`
}

export function outcomeText(c: Candidates): { title: string; body: string } {
  const state = c.purchase.state
  if (state !== "open") {
    const body = {
      matched: "This PayPal purchase is already matched to an account charge. Nothing is left to choose.",
      exact_cad_matched: "This PayPal purchase was already settled by an exact CAD match, so it is not open for account matching.",
      no_incoming_funds: "PayPal has not recorded any incoming bank funds for this purchase, so there is nothing to match yet. Import the PayPal export that includes them.",
      multiple_incoming_funds: "PayPal recorded more than one incoming bank funds row for this purchase, so matching cannot tell which one pays for it.",
      unresolved_group: "PayPal's rows for this purchase are not fully understood yet. Open the retained group and re-evaluate it first.",
    }[state]
    return { title: state === "matched" || state === "exact_cad_matched" ? "Nothing left to match" : "Matching is not available yet", body }
  }
  const reasons = c.outcome.reasons
  const lead = c.outcome.status === "automatic"
    ? "One charge qualifies and the app will match it on its own after the next import or re-evaluation."
    : "This purchase needs you to choose a charge."
  const parts: string[] = []
  if (reasons.includes("no_qualifying_charge")) parts.push("No charge is close enough to count automatically. A charge has to post within 24 hours of the purchase (within 1 calendar day when a time is missing) and land less than 50 cents from the expected amount")
  if (reasons.includes("multiple_qualifying_charges")) parts.push(`${c.outcome.qualifying_count} charges qualify, so the app will not pick one for you`)
  if (reasons.includes("competing_purchase_claim")) parts.push("The one charge that qualifies also qualifies for another PayPal purchase")
  if (reasons.includes("protected_charge")) parts.push("The one charge that qualifies carries a protected decision, which needs your explicit consent")
  if (reasons.includes("unsupported_precision")) parts.push("A charge in a currency without a 50-cent limit is close in time, so automatic matching never applies")
  return { title: lead, body: parts.length ? `${parts.join(". ")}.` : "" }
}

export function purchaseHeadline(p: Pick<NativePurchase, "description" | "currency" | "amount_minor" | "date" | "account_name">): string {
  return `${p.description}, ${formatMinor(p.currency, p.amount_minor)} on ${formatDay(p.date)} (${p.account_name})`
}

export function purchaseTimeText(c: Candidates): string {
  const { date, time, timezone, time_precision } = c.purchase
  if (time_precision === "timestamp" && time) return `${formatDay(date)} at ${time}${timezone ? ` ${timezone}` : ""}`
  if (time) return `${formatDay(date)}. PayPal gave ${time}${timezone ? ` ${timezone}` : ""}, which cannot be turned into an exact time, so only the date is used`
  return `${formatDay(date)}, with no time of day`
}

export function conditionLabel(condition: string): string {
  return {
    matching_needed: "Needs an account charge chosen",
    category_review: "Needs a category",
    cad_value_unavailable: "CAD value unavailable",
  }[condition] ?? condition
}

export const conditionHelp: Record<string, string> = {
  matching_needed: "You can fix this here: choose the account charge that paid for the purchase.",
  category_review: "You can fix this here: pick a category. It saves for this one purchase and learns no rule.",
  cad_value_unavailable: "Choosing a charge cannot fix this on its own. Reports leave this purchase out and mark their coverage incomplete until a CAD charge or PayPal's own CAD conversion supplies the amount.",
}

export function receiptSentences(result: MatchResult): string[] {
  const out = [`Matched ${result.charge.account_name} ${formatMinor(result.charge.currency, result.charge.amount_minor)} on ${formatDay(result.charge.date)} to ${result.purchase.account_name} purchase of ${formatMinor(result.purchase.currency, result.purchase.amount_minor)} on ${formatDay(result.purchase.date)}.`]
  if (result.actual_cad_cost.after_cents !== null)
    out.push(`The purchase now counts ${formatMinor("CAD", result.actual_cad_cost.after_cents)} as actual spending, once, on ${formatDay(result.purchase.date)}.`)
  else out.push(`The purchase still has no CAD value. ${result.charge.account_name} was charged in ${result.charge.currency}, so reports keep it out and flag it as incomplete.`)
  out.push(result.conditions_cleared.length ? `Cleared: ${result.conditions_cleared.map(conditionLabel).join(", ")}.` : "Nothing else was cleared.")
  if (result.conditions_remaining.length) out.push(`Still open: ${result.conditions_remaining.map(conditionLabel).join(", ")}.`)
  return out
}
