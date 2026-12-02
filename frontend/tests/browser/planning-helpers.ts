import { randomBytes, createHash } from "node:crypto"
import { expect, type APIRequestContext } from "@playwright/test"

export type PlanningWorkspace = { api: APIRequestContext; productionUrl: string }
export type FictionalRow = {
  date: string
  description: string
  amount: string
  category?: string
  kind?: string
  irregular?: boolean
  group_name?: string
}
export type SavedTransaction = {
  id: number
  date: string
  description: string
  account: string
  amount_cents: number
  kind: string
  category: string
  irregular: boolean
  group_name: string
  review_version: number
}
export type BudgetSnapshot = {
  month: string
  revision: number
  planned_income_cents: number | null
  category_targets: Record<string, number>
  target_total_cents: number
  planned_capacity_cents: number | null
}
export type Contribution = {
  contribution_id: string
  contribution_cents: number
  report_month: string
  category: string | null
  irregular: boolean
  origin: string
  transaction_id: number | null
  source_date: string | null
  description: string
  account: string | null
}
export type DashboardSnapshot = {
  scope: { month: string; include_irregular: boolean; basis: "actual" | "prorated" }
  snapshot_id: string
  total_cents: number
  categories: { category: string; total_cents: number }[]
  unallocated_plan_cents?: number
  top_merchants: { key: string; merchant_name: string; total_cents: number; transaction_count: number }[]
  comparison: { previous_month: string; difference_cents: number; percent_change: number | null; comparable: boolean }
  trend: { month: string; total_cents: number | null; observed_total_cents: number; coverage: string }[]
  coverage: {
    incomplete: boolean
    calendar_coverage_verified: boolean
    unreviewed_count: number
    omitted_count: number
  }
  available_months: string[]
  latest_observed_month: string | null
}
export type ContributionPage = {
  snapshot_id: string
  scope: { month: string; basis: string; regularity: string; category: string | null; merchant: string | null }
  total: number
  total_cents: number
  offset: number
  limit: number
  items: Contribution[]
}
export type PlanningReceipt<T> = {
  operation_id: string
  kind: string
  payload_hash: string
  result: T
}

export const operationId = () => randomBytes(16).toString("hex")

export async function getJson<T>(shell: PlanningWorkspace, path: string): Promise<T> {
  const response = await shell.api.get(`${shell.productionUrl}${path}`)
  expect(response.ok(), `${path}: ${await response.text()}`).toBe(true)
  return response.json() as Promise<T>
}

export function post(shell: PlanningWorkspace, path: string, data: unknown) {
  return shell.api.post(`${shell.productionUrl}${path}`, {
    headers: { Origin: shell.productionUrl, "Content-Type": "application/json" },
    data,
  })
}

export async function postJson<T>(shell: PlanningWorkspace, path: string, data: unknown): Promise<T> {
  const response = await post(shell, path, data)
  expect(response.ok(), `${path}: ${await response.text()}`).toBe(true)
  return response.json() as Promise<T>
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`
  }
  return JSON.stringify(value)
}

export function assertReceipt<T>(receipt: PlanningReceipt<T>, kind: string, payload: unknown, result: T) {
  expect(receipt).toEqual({
    operation_id: (payload as { operation_id: string }).operation_id,
    kind,
    payload_hash: createHash("sha256").update(canonical(payload)).digest("hex"),
    result,
  })
}

export async function savedTransactions(shell: PlanningWorkspace) {
  return (await getJson<SavedTransaction[]>(shell, "/api/transactions")).sort((a, b) => a.id - b.id)
}

export async function updateReview(
  shell: PlanningWorkspace, transaction: SavedTransaction,
  changes: Partial<Pick<SavedTransaction, "kind" | "category" | "irregular" | "group_name">>,
) {
  const expected = {
    kind: transaction.kind, category: transaction.category,
    irregular: transaction.irregular, group_name: transaction.group_name,
  }
  await postJson(shell, "/api/update", {
    id: transaction.id, expected, expected_review_version: transaction.review_version,
    changes: { ...expected, ...changes },
  })
}

export async function seedPlanningRows(
  shell: PlanningWorkspace, rows: FictionalRow[],
  account = "Fictional planning card", selected = rows.map((_, index) => index),
) {
  const previous = new Set((await savedTransactions(shell)).map(row => row.id))
  const cell = (value: string) => `"${value.replaceAll('"', '""')}"`
  const preview = await postJson<{ token: string; rows: unknown[] }>(shell, "/api/preview", {
    account,
    source: [
      "Date,Description,Amount",
      ...rows.map(row => [row.date, row.description, row.amount].map(cell).join(",")),
    ].join("\n"),
    mapping: { date: "Date", description: "Description", amount: "Amount", date_format: "%Y-%m-%d", expense_positive: false },
  })
  expect(preview.rows).toHaveLength(rows.length)
  await postJson(shell, "/api/commit", { token: preview.token, selected })
  const created = (await savedTransactions(shell)).filter(row => !previous.has(row.id))
  expect(created).toHaveLength(selected.length)
  for (const [position, index] of selected.entries()) {
    const row = rows[index]
    const transaction = created[position]
    expect(transaction.description).toBe(row.description)
    if (row.kind !== undefined || row.category !== undefined || row.irregular !== undefined || row.group_name !== undefined) {
      await updateReview(shell, transaction, {
        kind: row.kind ?? transaction.kind, category: row.category ?? transaction.category,
        irregular: row.irregular ?? transaction.irregular, group_name: row.group_name ?? transaction.group_name,
      })
    }
  }
  return (await savedTransactions(shell)).filter(row => !previous.has(row.id))
}

export function dashboard(shell: PlanningWorkspace, month: string, basis = "actual", includeIrregular = false) {
  return getJson<DashboardSnapshot>(shell,
    `/api/dashboard?${new URLSearchParams({ month, basis, all: includeIrregular ? "1" : "0" })}`)
}

export async function allContributions(
  shell: PlanningWorkspace, snapshot: DashboardSnapshot,
  filter: { category?: string; merchant?: string } = {}, limit = 7,
) {
  const items: Contribution[] = []
  let total = 0
  let totalCents: number | undefined
  do {
    const offset = items.length
    const query = new URLSearchParams({
      month: snapshot.scope.month, basis: snapshot.scope.basis,
      regularity: snapshot.scope.include_irregular ? "all" : "regular",
      snapshot_id: snapshot.snapshot_id, offset: String(offset), limit: String(limit), ...filter,
    })
    const page = await getJson<ContributionPage>(shell, `/api/dashboard/transactions?${query}`)
    expect(page.snapshot_id).toBe(snapshot.snapshot_id)
    expect(page.scope).toMatchObject({
      month: snapshot.scope.month, basis: snapshot.scope.basis,
      regularity: snapshot.scope.include_irregular ? "all" : "regular",
      category: filter.category ?? null, merchant: filter.merchant ?? null,
    })
    expect(page.offset).toBe(offset)
    expect(page.limit).toBe(limit)
    expect(page.items.length).toBeLessThanOrEqual(limit)
    if (totalCents !== undefined) {
      expect(page.total_cents).toBe(totalCents)
      expect(page.total).toBe(total)
    }
    total = page.total
    totalCents = page.total_cents
    expect(page.items.length).toBe(Math.min(limit, total - offset))
    items.push(...page.items)
  } while (items.length < total)
  expect(new Set(items.map(item => item.contribution_id)).size).toBe(total)
  expect(items.reduce((sum, item) => sum + item.contribution_cents, 0)).toBe(totalCents)
  expect(items.every(item => item.report_month === snapshot.scope.month)).toBe(true)
  if (!snapshot.scope.include_irregular) expect(items.every(item => !item.irregular)).toBe(true)
  return { items, total, total_cents: totalCents }
}

export function saveBudget(
  shell: PlanningWorkspace, month: string, expectedRevision: number,
  targets: Record<string, number>, income: number | null = null,
) {
  const payload = {
    month, expected_revision: expectedRevision, operation_id: operationId(),
    planned_income_cents: income, category_targets: targets,
  }
  return postJson<{ result: BudgetSnapshot; receipt: PlanningReceipt<BudgetSnapshot> }>(shell, "/api/budgets", payload)
}
