import { array, bool, ContractError, integer, nullable, object, oneOf, positiveId, text } from "./contract.ts"
import { month, nonnegative, opaque } from "./dashboard.ts"
import { budgetCategories, canonicalPayload } from "./planning.ts"

export function isoDate(value: unknown) {
  const result = text(value)
  if (!/^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(result) ||
      new Date(`${result}T12:00:00Z`).toISOString().slice(0, 10) !== result) throw new ContractError()
  return result
}
export function parseObligation(value: unknown) {
  const item = object(value)
  return { id: positiveId(item.id), revision: nonnegative(item.revision), name: text(item.name),
    section: oneOf(item.section, ["bill", "subscription"] as const), cadence: oneOf(item.cadence, ["monthly", "yearly"] as const),
    amount_cents: positiveId(item.amount_cents), anchor_date: isoDate(item.anchor_date),
    category: oneOf(item.category, budgetCategories), status: oneOf(item.status, ["active", "paused"] as const),
    transaction_ids: array(item.transaction_ids, positiveId),
    explicit_transaction_ids: array(item.explicit_transaction_ids ?? item.transaction_ids, positiveId),
    monthly_equivalent_cents: nonnegative(item.monthly_equivalent_cents), annual_equivalent_cents: positiveId(item.annual_equivalent_cents),
    monthly_equivalent_is_rounded: bool(item.monthly_equivalent_is_rounded),
    end_date: item.end_date === undefined ? null : nullable(item.end_date, isoDate),
    coverage_start_month: item.coverage_start_month === undefined ? null : nullable(item.coverage_start_month, month),
    price_history: item.price_history === undefined ? [] : array(item.price_history, value => {
      const row = object(value)
      return { effective_from: isoDate(row.effective_from), amount_cents: positiveId(row.amount_cents), revision: positiveId(row.revision) }
    }),
    price_changes: array(item.price_changes, value => {
      const row = object(value)
      return { transaction_id: positiveId(row.transaction_id), actual_cents: integer(row.actual_cents), expected_cents: positiveId(row.expected_cents) }
    }) }
}
export type Obligation = ReturnType<typeof parseObligation>
export function parseRecurring(value: unknown) {
  const item = object(value)
  const entities = item.entity_pagination === undefined ? null : object(item.entity_pagination)
  const candidates = item.candidate_pagination === undefined ? null : object(item.candidate_pagination)
  const upcoming = item.upcoming_scope === undefined ? null : object(item.upcoming_scope)
  return { month: month(item.month), horizon_months: item.horizon_months === undefined ? 1 : positiveId(item.horizon_months),
    entity_pagination: entities ? { offset: nonnegative(entities.offset), limit: positiveId(entities.limit),
      bills_total: nonnegative(entities.bills_total), subscriptions_total: nonnegative(entities.subscriptions_total) } : null,
    candidate_pagination: candidates ? { offset: nonnegative(candidates.offset), limit: positiveId(candidates.limit), total: nonnegative(candidates.total) } : null,
    upcoming_scope: upcoming ? { from_date: isoDate(upcoming.from_date), to_date: isoDate(upcoming.to_date),
      horizon_months: positiveId(upcoming.horizon_months), offset: nonnegative(upcoming.offset), limit: positiveId(upcoming.limit), total: nonnegative(upcoming.total) } : null,
    subscriptions: array(item.subscriptions, parseObligation), bills: array(item.bills, parseObligation),
    candidates: array(item.candidates, value => {
      const row = object(value)
      return { key: opaque(row.key), name: text(row.name), account: text(row.account), category: oneOf(row.category, budgetCategories),
        cadence: oneOf(row.cadence, ["monthly", "yearly"] as const), amount_cents: positiveId(row.amount_cents),
        anchor_date: isoDate(row.anchor_date), transaction_ids: array(row.transaction_ids, positiveId), reason: text(row.reason) }
    }),
    upcoming_estimates: array(item.upcoming_estimates, value => {
      const row = object(value)
      return { obligation_id: positiveId(row.obligation_id), name: text(row.name), date: isoDate(row.date),
        amount_cents: positiveId(row.amount_cents), status: oneOf(row.status, ["actual", "estimate"] as const),
        expected_amount_cents: row.expected_amount_cents === undefined ? null : positiveId(row.expected_amount_cents),
        transaction_ids: array(row.transaction_ids, positiveId), coverage: text(row.coverage) }
    }) }
}
export type RecurringSnapshot = ReturnType<typeof parseRecurring>
export type RecurringCandidate = RecurringSnapshot["candidates"][number]
export type RecurringPayload = {
  id: number | null; expected_revision: number; operation_id: string; name: string; section: "bill" | "subscription"
  cadence: "monthly" | "yearly"; amount_cents: number; anchor_date: string; category: typeof budgetCategories[number]
  status: "active" | "paused"; transaction_ids: number[]
  end_date?: string | null; price_effective_from?: string | null; coverage_start_month?: string | null
}
export function obligationMatches(result: Obligation, payload: RecurringPayload) {
  return result.revision === payload.expected_revision + 1 && (payload.id === null || result.id === payload.id) &&
    result.name === payload.name && result.section === payload.section && result.cadence === payload.cadence &&
    result.amount_cents === payload.amount_cents && result.anchor_date === payload.anchor_date &&
    result.category === payload.category && result.status === payload.status &&
    (payload.end_date === undefined || result.end_date === payload.end_date) &&
    (payload.coverage_start_month === undefined || result.coverage_start_month === payload.coverage_start_month) &&
    (payload.price_effective_from == null || result.price_history.some(price => price.effective_from === payload.price_effective_from &&
      price.amount_cents === payload.amount_cents && price.revision === result.revision)) &&
    canonicalPayload([...result.explicit_transaction_ids].sort((a, b) => a - b)) ===
    canonicalPayload([...payload.transaction_ids].sort((a, b) => a - b))
}
