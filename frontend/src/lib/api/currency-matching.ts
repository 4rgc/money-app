import { array, bool, ContractError, integer, object, oneOf, positiveId, text } from "./contract.ts"
import { nonnegative, opaque } from "./dashboard.ts"
import { operationId } from "./accounts.ts"
import { canonicalPayload } from "./planning.ts"
import { currencies, currencyPrecision, isoDay } from "./conversion-rules.ts"

export type Currency = (typeof currencies)[number]
export const categoryNames = ["Dining", "Home", "Health", "Entertainment", "Groceries", "Transportation", "Shopping", "Utilities", "Other", "Uncategorized"] as const

export function hash64(value: unknown) {
  const result = text(value)
  if (!/^[a-f0-9]{64}$/.test(result)) throw new ContractError()
  return result
}
const nullableInt = (value: unknown) => value === null ? null : integer(value)
const nullableId = (value: unknown) => value === null ? null : positiveId(value)
const nullableText = (value: unknown) => value === null ? null : text(value)
const nullableDay = (value: unknown) => value === null ? null : isoDay(text(value))
const currency = (value: unknown) => oneOf(value, currencies)

export function purchaseKey(group_id: string, event_key: string) {
  return `${group_id}:${event_key}`
}

function purchaseFacts(value: unknown) {
  const row = object(value)
  return { group_id: hash64(row.group_id), event_key: hash64(row.event_key), currency: currency(row.currency),
    amount_minor: integer(row.amount_minor), date: isoDay(text(row.date)), account_name: opaque(row.account_name) }
}

function expected(value: unknown) {
  const row = object(value), status = oneOf(row.status, ["available", "unavailable"] as const)
  const result = { status, reason: nullableText(row.reason), method: nullableText(row.method),
    expected_currency: row.expected_currency === null ? null : currency(row.expected_currency),
    expected_amount_minor: nullableInt(row.expected_amount_minor), rule_id: nullableId(row.rule_id),
    rule_revision: nullableId(row.rule_revision), rate_requested_date: nullableDay(row.rate_requested_date),
    rate_date: nullableDay(row.rate_date), used_preceding_business_day: bool(row.used_preceding_business_day),
    fee_applied: bool(row.fee_applied) }
  if ((status === "available") !== (result.expected_amount_minor !== null && result.expected_currency !== null)) throw new ContractError()
  return result
}
export type Expected = ReturnType<typeof expected>

function charge(value: unknown) {
  const row = object(value)
  const result = { source_id: nullableId(row.source_id), transaction_id: nullableId(row.transaction_id),
    import_id: nullableId(row.import_id), source_row: nullableId(row.source_row), account_id: positiveId(row.account_id),
    currency: currency(row.currency), amount_minor: integer(row.amount_minor), source_date: isoDay(text(row.source_date)),
    source_time: nullableText(row.source_time), source_timezone: nullableText(row.source_timezone),
    timestamp_utc: nullableText(row.timestamp_utc), description: nullableText(row.description) }
  if (result.source_id === null && result.transaction_id === null) throw new ContractError()
  return result
}
export type Charge = ReturnType<typeof charge>

const protectionCodes = ["manual_decision", "linked_allocation", "linked_recurrence", "linked_transfer", "transfer_intent"] as const
export type Protection = (typeof protectionCodes)[number]

function timeDistance(value: unknown) {
  const distance = object(value)
  return { precision: oneOf(distance.precision, ["timestamp", "date"] as const),
    seconds: nullableInt(distance.seconds), days: nullableInt(distance.days) }
}

function item(value: unknown) {
  const row = object(value)
  const result = { charge: charge(row.charge), account_name: opaque(row.account_name),
    expected: expected(row.expected),
    time_distance: timeDistance(row.time_distance),
    value_difference_minor: nullableInt(row.value_difference_minor),
    within_time_limit: bool(row.within_time_limit), within_value_limit: bool(row.within_value_limit),
    qualifies: bool(row.qualifies), auto_eligible: bool(row.auto_eligible),
    protections: array(row.protections, entry => oneOf(entry, protectionCodes)),
    reasons: array(row.reasons, text),
    claimed_by: array(row.claimed_by, entry => { const claim = object(entry); return { group_id: hash64(claim.group_id), event_key: hash64(claim.event_key) } }),
    rank: positiveId(row.rank) }
  if (result.value_difference_minor !== null && result.value_difference_minor < 0) throw new ContractError()
  if (result.auto_eligible && (!result.qualifies || result.protections.length)) throw new ContractError()
  return result
}
export type CandidateItem = ReturnType<typeof item>
export function chargeIdentity(value: Pick<Charge, "source_id" | "transaction_id">) {
  return `${value.source_id ?? "none"}:${value.transaction_id ?? "none"}`
}

export const outcomeReasons = ["no_qualifying_charge", "multiple_qualifying_charges", "competing_purchase_claim", "protected_charge", "unsupported_precision"] as const
const purchaseStates = ["open", "matched", "exact_cad_matched", "no_incoming_funds", "multiple_incoming_funds", "unresolved_group"] as const

export function parseCandidates(value: unknown) {
  const row = object(value), purchase = object(row.purchase), outcome = object(row.outcome), versions = object(row.versions)
  const items = array(row.items, item), offset = nonnegative(row.offset), limit = positiveId(row.limit), total = nonnegative(row.total)
  const state = oneOf(purchase.state, purchaseStates), status = oneOf(outcome.status, ["automatic", "review", "unavailable"] as const)
  const reasons = array(outcome.reasons, text)
  const parsed = {
    policy: opaque(row.policy), snapshot_id: hash64(row.snapshot_id),
    versions: { rate_batch_id: versions.rate_batch_id === null ? null : hash64(versions.rate_batch_id) },
    purchase: { ...purchaseFacts(purchase), state, account_id: positiveId(purchase.account_id),
      time: nullableText(purchase.time), timezone: nullableText(purchase.timezone),
      time_precision: oneOf(purchase.time_precision, ["timestamp", "date"] as const),
      cad_amount_cents: nullableInt(purchase.cad_amount_cents), cad_authority: nullableText(purchase.cad_authority),
      precision: nonnegative(purchase.precision) },
    outcome: { status, reasons, qualifying_count: nonnegative(outcome.qualifying_count),
      unavailable_expectations: array(outcome.unavailable_expectations, entry => {
        const unavailable = object(entry); return { account_name: opaque(unavailable.account_name), reason: text(unavailable.reason) }
      }) },
    offset, limit, total, incompatible_count: nonnegative(row.incompatible_count), items,
  }
  if (items.length > limit || offset + items.length > total || new Set(items.map(entry => chargeIdentity(entry.charge))).size !== items.length ||
      parsed.purchase.precision !== currencyPrecision[parsed.purchase.currency] ||
      (state !== "open" && (total !== 0 || items.length !== 0))) throw new ContractError()
  return parsed
}
export type Candidates = ReturnType<typeof parseCandidates>

const stringList = (value: unknown) => array(value, entry => oneOf(entry, ["matching_needed", "cad_value_unavailable", "category_review"] as const))

function nativePurchase(value: unknown) {
  const row = object(value), conditions = stringList(row.conditions)
  const result = { group_id: hash64(row.group_id), event_key: hash64(row.event_key), date: isoDay(text(row.date)),
    description: text(row.description), account_id: positiveId(row.account_id), account_name: opaque(row.account_name),
    currency: currency(row.currency), amount_minor: integer(row.amount_minor), cad_amount_cents: nullableInt(row.cad_amount_cents),
    cad_authority: nullableText(row.cad_authority), valuation_status: oneOf(row.valuation_status, ["actual_cad", "unavailable"] as const),
    transaction_id: nullableId(row.transaction_id), category: oneOf(row.category, categoryNames), irregular: bool(row.irregular),
    group_name: text(row.group_name), review_version: nonnegative(row.review_version), manual_override: bool(row.manual_override),
    matching_state: text(row.matching_state), matching_needed: bool(row.matching_needed), conditions }
  if (result.matching_needed !== conditions.includes("matching_needed") ||
      (result.valuation_status === "actual_cad") !== (result.cad_amount_cents !== null)) throw new ContractError()
  return result
}
export type NativePurchase = ReturnType<typeof nativePurchase>
export const purchaseStatesFilter = ["all", "matching_needed", "review", "cad_unavailable"] as const
export type PurchaseFilter = (typeof purchaseStatesFilter)[number]
export function parseNativePurchases(value: unknown) {
  const row = object(value), items = array(row.items, nativePurchase)
  const parsed = { state: oneOf(row.state, purchaseStatesFilter), offset: nonnegative(row.offset), limit: positiveId(row.limit),
    total: nonnegative(row.total), items, workspace_id: opaque(row.workspace_id) }
  if (items.length > parsed.limit || parsed.offset + items.length > parsed.total ||
      new Set(items.map(entry => purchaseKey(entry.group_id, entry.event_key))).size !== items.length) throw new ContractError()
  return parsed
}
export type NativePurchasePage = ReturnType<typeof parseNativePurchases>

export function parseMatch(value: unknown) {
  const row = object(value), purchase = object(row.purchase), picked = object(row.charge), cost = object(row.actual_cad_cost)
  const parsed = {
    policy: opaque(row.policy), authority: oneOf(row.authority, ["manual", "automatic"] as const), snapshot_id: hash64(row.snapshot_id),
    purchase: { ...purchaseFacts(purchase), incoming_event_key: hash64(purchase.incoming_event_key) },
    charge: { source_id: positiveId(picked.source_id), transaction_id: nullableId(picked.transaction_id), account_id: positiveId(picked.account_id),
      account_name: opaque(picked.account_name), currency: currency(picked.currency), amount_minor: integer(picked.amount_minor),
      date: isoDay(text(picked.date)), description: nullableText(picked.description) },
    expected: expected(row.expected), value_difference_minor: nullableInt(row.value_difference_minor),
    time_distance: timeDistance(row.time_distance),
    created_source: bool(row.created_source), protected_consent: bool(row.protected_consent),
    pool: { total: nonnegative(object(row.pool).total), qualifying_count: nonnegative(object(row.pool).qualifying_count) },
    actual_cad_cost: { before_cents: nullableInt(cost.before_cents), after_cents: nullableInt(cost.after_cents), cad_value_needed: bool(cost.cad_value_needed) },
    purchase_transaction_id: nullableId(row.purchase_transaction_id),
    conditions_cleared: stringList(row.conditions_cleared), conditions_remaining: stringList(row.conditions_remaining),
    excluded_funding: bool(row.excluded_funding), workspace_id: opaque(row.workspace_id), include_protected: bool(row.include_protected),
  }
  if (parsed.actual_cad_cost.cad_value_needed !== (parsed.actual_cad_cost.after_cents === null) ||
      parsed.conditions_remaining.includes("cad_value_unavailable") !== parsed.actual_cad_cost.cad_value_needed) throw new ContractError()
  return parsed
}
export type MatchResult = ReturnType<typeof parseMatch>
export function parseMatchPreview(value: unknown) {
  return { ...parseMatch(value), preview_token: hash64(object(value).preview_token) }
}
export type MatchPreview = ReturnType<typeof parseMatchPreview>

export type Selection = { source_id: number | null; transaction_id: number | null }
export type MatchFields = Selection & { group_id: string; event_key: string; include_protected: boolean }
export type MatchPayload = MatchFields & { preview_token: string; operation_id: string; confirm: true }

export function parseMatchReceipt(value: unknown) {
  const row = object(value)
  if (row.kind !== "paypal_currency_match") throw new ContractError()
  return { operation_id: operationId(row.operation_id), kind: "paypal_currency_match" as const,
    payload_hash: hash64(row.payload_hash), result: parseMatch(row.result) }
}
export type MatchReceipt = ReturnType<typeof parseMatchReceipt>

function withoutToken(preview: MatchPreview): MatchResult {
  const rest: Partial<MatchPreview> = { ...preview }
  delete rest.preview_token
  return rest as MatchResult
}
export function matchReceiptMatches(receipt: MatchReceipt, preview: MatchPreview, payload: MatchPayload, digest: string) {
  return receipt.operation_id === payload.operation_id && receipt.payload_hash === digest &&
    canonicalPayload(receipt.result) === canonicalPayload(withoutToken(preview))
}
export function previewAnswersSelection(preview: MatchPreview, fields: MatchFields, workspace: string) {
  return preview.workspace_id === workspace && preview.include_protected === fields.include_protected &&
    preview.purchase.group_id === fields.group_id && preview.purchase.event_key === fields.event_key &&
    preview.charge.transaction_id === fields.transaction_id &&
    (fields.source_id === null || preview.charge.source_id === fields.source_id)
}

export function parseCategoryResult(value: unknown) {
  const row = object(value)
  const parsed = { group_id: hash64(row.group_id), event_key: hash64(row.event_key), category: oneOf(row.category, categoryNames),
    irregular: bool(row.irregular), group_name: text(row.group_name), manual_override: bool(row.manual_override),
    review_version: positiveId(row.review_version), workspace_id: opaque(row.workspace_id) }
  if (!parsed.manual_override) throw new ContractError()
  return parsed
}
export type CategoryResult = ReturnType<typeof parseCategoryResult>
export function parseCategoryReceipt(value: unknown) {
  const row = object(value)
  if (row.kind !== "paypal_native_category") throw new ContractError()
  return { operation_id: operationId(row.operation_id), kind: "paypal_native_category" as const,
    payload_hash: hash64(row.payload_hash), result: parseCategoryResult(row.result) }
}
export type CategoryReceipt = ReturnType<typeof parseCategoryReceipt>
export type CategoryPayload = { group_id: string; event_key: string; expected_review_version: number; category: string;
  irregular: boolean; group_name: string; operation_id: string }
export function categoryReceiptMatches(receipt: CategoryReceipt, payload: CategoryPayload, digest: string, workspace: string) {
  const result = receipt.result
  return receipt.operation_id === payload.operation_id && receipt.payload_hash === digest && result.workspace_id === workspace &&
    result.group_id === payload.group_id && result.event_key === payload.event_key && result.category === payload.category &&
    result.irregular === payload.irregular && result.group_name === payload.group_name &&
    result.review_version === payload.expected_review_version + 1
}
