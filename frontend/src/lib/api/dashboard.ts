import { array, bool, ContractError, finiteNumber, integer, nullable, object, oneOf, positiveId, text } from "./contract.ts"

export type ReportScope = { month: string; include_irregular: boolean; basis: "actual" | "prorated" }
export function month(value: unknown): string {
  const result = text(value)
  if (!/^(?!0000)[0-9]{4}-(0[1-9]|1[0-2])$/.test(result)) throw new ContractError()
  return result
}
export function nonnegative(value: unknown): number {
  const result = integer(value)
  if (result < 0) throw new ContractError()
  return result
}
export function opaque(value: unknown): string {
  const result = text(value)
  if (!result || result.length > 1024) throw new ContractError()
  return result
}
export function parseScope(value: unknown): ReportScope {
  const item = object(value)
  return { month: month(item.month), include_irregular: bool(item.include_irregular),
    basis: oneOf(item.basis, ["actual", "prorated"] as const) }
}
export function sameScope(a: ReportScope, b: ReportScope) {
  return a.month === b.month && a.basis === b.basis && a.include_irregular === b.include_irregular
}
export function parseCoverage(value: unknown) {
  const item = object(value)
  return { incomplete: bool(item.incomplete), calendar_coverage_verified: bool(item.calendar_coverage_verified),
    unreviewed_count: nonnegative(item.unreviewed_count), omitted_count: nonnegative(item.omitted_count),
    unknown_import_count: nonnegative(item.unknown_import_count),
    paypal_unresolved_count: nonnegative(item.paypal_unresolved_count),
    paypal_overlap_count: nonnegative(item.paypal_overlap_count),
    foreign_rate_unavailable_count: item.foreign_rate_unavailable_count === undefined ? 0 : nonnegative(item.foreign_rate_unavailable_count),
    planning_review_reasons: item.planning_review_reasons === undefined ? [] : array(item.planning_review_reasons, text) }
}
export function parseDashboard(value: unknown) {
  const item = object(value), comparison = object(item.comparison)
  const categories = array(item.categories, value => {
    const category = object(value)
    return { category: text(category.category), total_cents: integer(category.total_cents),
      previous_total_cents: nullable(category.previous_total_cents, integer),
      difference_cents: nullable(category.difference_cents, integer),
      percent_change: nullable(category.percent_change, finiteNumber),
      target_cents: category.target_cents === undefined ? null : nullable(category.target_cents, nonnegative),
      regular_total_cents: category.regular_total_cents === undefined ? null : integer(category.regular_total_cents),
      target_variance_cents: category.target_variance_cents === undefined ? null : nullable(category.target_variance_cents, integer) }
  })
  const total_cents = integer(item.total_cents)
  const unallocated_plan_cents = item.unallocated_plan_cents === undefined ? 0 : integer(item.unallocated_plan_cents)
  if (new Set(categories.map(row => row.category)).size !== categories.length ||
      categories.reduce((sum, row) => sum + BigInt(row.total_cents), BigInt(unallocated_plan_cents)) !== BigInt(total_cents)) throw new ContractError()
  const trend = array(item.trend, value => {
    const point = object(value)
    return { month: month(point.month), total_cents: nullable(point.total_cents, integer),
      observed_total_cents: integer(point.observed_total_cents), coverage: text(point.coverage) }
  })
  if (new Set(trend.map(row => row.month)).size !== trend.length || trend.length !== 12) throw new ContractError()
  const category_trends = array(item.category_trends, value => {
    const series = object(value)
    const months = array(series.months, value => {
      const point = object(value)
      return { month: month(point.month), total_cents: nullable(point.total_cents, integer),
        observed_total_cents: integer(point.observed_total_cents), coverage: oneOf(point.coverage, ["observed", "no_observations"] as const) }
    })
    if (months.length !== trend.length || months.some((point, index) => point.month !== trend[index].month)) throw new ContractError()
    return { category: text(series.category), months }
  })
  if (new Set(category_trends.map(series => series.category)).size !== category_trends.length) throw new ContractError()
  return { scope: parseScope(item.scope), snapshot_id: opaque(item.snapshot_id),
    workspace_id: item.workspace_id === undefined ? null : opaque(item.workspace_id),
    total_cents, unallocated_plan_cents, categories,
    top_merchants: array(item.top_merchants, value => {
      const merchant = object(value)
      return { key: opaque(merchant.key), merchant_name: text(merchant.merchant_name),
        total_cents: integer(merchant.total_cents), transaction_count: nonnegative(merchant.transaction_count) }
    }),
    comparison: { previous_month: month(comparison.previous_month),
      difference_cents: nullable(comparison.difference_cents, integer),
      percent_change: nullable(comparison.percent_change, finiteNumber), comparable: bool(comparison.comparable) },
    trend, category_trends, coverage: parseCoverage(item.coverage), available_months: array(item.available_months, month),
    latest_observed_month: nullable(item.latest_observed_month, month) }
}
export type Dashboard = ReturnType<typeof parseDashboard>
export type ContributionFilter = { category?: string; merchant?: string }
export function parseContributions(value: unknown) {
  const item = object(value), scope = object(item.scope)
  const items = array(item.items, value => {
    const row = object(value)
    return { contribution_id: opaque(row.contribution_id), contribution_cents: integer(row.contribution_cents),
      report_month: month(row.report_month), category: nullable(row.category, text), irregular: bool(row.irregular),
      origin: text(row.origin), transaction_id: nullable(row.transaction_id, positiveId),
      source_date: nullable(row.source_date, text), description: text(row.description), account: nullable(row.account, text),
      source_amount_cents: row.source_amount_cents === undefined ? null : nullable(row.source_amount_cents, integer) }
  })
  const total = nonnegative(item.total), offset = nonnegative(item.offset), limit = positiveId(item.limit)
  if (items.length > limit || offset + items.length > total ||
      new Set(items.map(row => row.contribution_id)).size !== items.length) throw new ContractError()
  const total_cents = integer(item.total_cents)
  if (offset === 0 && items.length === total &&
      items.reduce((sum, row) => sum + BigInt(row.contribution_cents), 0n) !== BigInt(total_cents)) throw new ContractError()
  return { snapshot_id: opaque(item.snapshot_id),
    scope: { month: month(scope.month), basis: oneOf(scope.basis, ["actual", "prorated"] as const),
      regularity: oneOf(scope.regularity, ["regular", "all"] as const),
      category: scope.category == null ? null : text(scope.category),
      merchant: scope.merchant == null ? null : text(scope.merchant) },
    total, total_cents, offset, limit, items }
}
export type Contributions = ReturnType<typeof parseContributions>
