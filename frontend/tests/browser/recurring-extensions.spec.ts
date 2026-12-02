import { test, expect } from "./fixtures"
import { dashboard, getJson, operationId, postJson, savedTransactions, seedPlanningRows } from "./planning-helpers"

type RecurringPage = {
  bills: { id: number; name: string; revision: number; end_date: string | null; price_history: { effective_from: string; amount_cents: number }[] }[]
  subscriptions: { id: number; name: string }[]
  candidates: { key: string; name: string }[]
  upcoming_estimates: { obligation_id: number; date: string; amount_cents: number; status: string }[]
  entity_pagination: { bills_total: number; subscriptions_total: number; offset: number; limit: number }
  candidate_pagination: { total: number; offset: number; limit: number }
  upcoming_scope: { from_date: string; to_date: string; total: number; offset: number; limit: number }
}

test("explicit recurring end date and future price revision preserve earlier forecasts and never book spending", async ({ shell }) => {
  await shell.page.goto(`${shell.productionUrl}/#recurring`)
  await shell.page.getByLabel("Forecast month", { exact: true }).fill("2026-11")
  await shell.page.getByRole("button", { name: "Create obligation", exact: true }).click()
  await shell.page.getByLabel("Name", { exact: true }).fill("Fictional effective-price bill")
  await shell.page.getByLabel("Expected amount (CAD)", { exact: true }).fill("10.00")
  await shell.page.getByLabel("Calendar anchor", { exact: true }).fill("2026-11-30")
  await shell.page.getByLabel("End date (optional)", { exact: true }).fill("2027-01-31")
  await shell.page.getByRole("button", { name: "Save obligation", exact: true }).click()
  await expect(shell.page.getByRole("status").filter({ hasText: "Obligation saved." })).toBeVisible()
  const before = await getJson<RecurringPage>(shell, "/api/recurring?month=2026-11&horizon_months=4")
  expect(before.bills).toHaveLength(1)
  expect(before.upcoming_estimates.map(row => [row.date, row.amount_cents])).toEqual([
    ["2026-11-30", 1000], ["2026-12-30", 1000], ["2027-01-30", 1000],
  ])
  await shell.page.getByLabel("Expected amount (CAD)", { exact: true }).fill("12.00")
  await shell.page.getByRole("button", { name: "Save obligation", exact: true }).click()
  await expect(shell.page.getByRole("status").filter({ hasText: "Choose an explicit price effective date" })).toBeVisible()
  expect((await getJson<RecurringPage>(shell, "/api/recurring?month=2026-11")).bills[0].revision).toBe(1)
  await shell.page.getByLabel("Price effective date", { exact: true }).fill("2027-01-01")
  await shell.page.getByRole("button", { name: "Save obligation", exact: true }).click()
  await expect(shell.page.getByRole("status").filter({ hasText: "Obligation saved." })).toBeVisible()
  const after = await getJson<RecurringPage>(shell, "/api/recurring?month=2026-11&horizon_months=4")
  expect(after.bills[0]).toMatchObject({ revision: 2, end_date: "2027-01-31" })
  expect(after.bills[0].price_history).toEqual([
    expect.objectContaining({ effective_from: "2026-11-30", amount_cents: 1000 }),
    expect.objectContaining({ effective_from: "2027-01-01", amount_cents: 1200 }),
  ])
  expect(after.upcoming_estimates.map(row => [row.date, row.amount_cents])).toEqual([
    ["2026-11-30", 1000], ["2026-12-30", 1000], ["2027-01-30", 1200],
  ])
  await shell.page.getByText("Effective price history", { exact: true }).click()
  const history = shell.page.getByRole("region", { name: "Saved effective price history", exact: true })
  await expect(history).toContainText("2026-11-30")
  await expect(history).toContainText("$10.00")
  await expect(history).toContainText("2027-01-01")
  await expect(history).toContainText("$12.00")
  expect(await savedTransactions(shell)).toEqual([])
  expect((await dashboard(shell, "2027-01")).trend.at(-1)?.total_cents).toBeNull()
})

test("cross-year forecasts and all three recurring collections paginate completely while Overview shows only the nearest five from today", async ({ shell }) => {
  test.setTimeout(90_000)
  await seedPlanningRows(shell, Array.from({ length: 25 }, (_, index) =>
    ["09", "10", "11"].map(month => ({
      date: `2026-${month}-15`, description: `Fictional extension candidate ${String.fromCharCode(65 + index)}`,
      amount: "-1.00", category: "Dining",
    }))).flat())
  const ledger = await savedTransactions(shell)
  for (const section of ["bill", "subscription"]) {
    for (let index = 0; index < 25; index += 1) {
      await postJson(shell, "/api/recurring", {
        id: null, expected_revision: 0, operation_id: operationId(),
        name: `Fictional extension ${section} ${String(index).padStart(2, "0")}`,
        section, cadence: "monthly", amount_cents: section === "bill" ? 100 : 200,
        anchor_date: "2026-12-31", category: "Utilities", status: "active", transaction_ids: [],
      })
    }
  }
  const query = "month=2026-12&horizon_months=3&from_date=2026-12-20"
  const first = await getJson<RecurringPage>(shell,
    `/api/recurring?${query}&entity_limit=7&candidate_limit=7&upcoming_limit=7`)
  expect(first.entity_pagination).toMatchObject({ bills_total: 25, subscriptions_total: 25, offset: 0, limit: 7 })
  expect(first.candidate_pagination).toMatchObject({ total: 25, offset: 0, limit: 7 })
  expect(first.upcoming_scope).toMatchObject({ from_date: "2026-12-20", to_date: "2027-02-28", total: 150, limit: 7 })
  const entities: number[] = [], candidates: string[] = []
  for (const offset of [0, 7, 14, 21]) {
    const page = await getJson<RecurringPage>(shell,
      `/api/recurring?${query}&entity_limit=7&entity_offset=${offset}&candidate_limit=7&candidate_offset=${offset}`)
    expect(page.entity_pagination.offset).toBe(offset)
    expect(page.candidate_pagination.offset).toBe(offset)
    entities.push(...page.bills.map(row => row.id), ...page.subscriptions.map(row => row.id))
    candidates.push(...page.candidates.map(row => row.key))
  }
  expect(entities).toHaveLength(50)
  expect(new Set(entities).size).toBe(50)
  expect(candidates).toHaveLength(25)
  expect(new Set(candidates).size).toBe(25)
  const occurrences: RecurringPage["upcoming_estimates"] = []
  for (let offset = 0; offset < 150; offset += 7) {
    const page = await getJson<RecurringPage>(shell,
      `/api/recurring?${query}&upcoming_limit=7&upcoming_offset=${offset}`)
    expect(page.upcoming_scope).toMatchObject({ total: 150, offset, limit: 7 })
    occurrences.push(...page.upcoming_estimates)
  }
  expect(occurrences).toHaveLength(150)
  expect(new Set(occurrences.map(row => `${row.obligation_id}:${row.date}`)).size).toBe(150)
  expect([...new Set(occurrences.map(row => row.date))]).toEqual(["2026-12-31", "2027-01-31", "2027-02-28"])
  expect(occurrences.every(row => row.status === "estimate")).toBe(true)
  await shell.page.clock.setFixedTime(new Date("2026-12-20T12:00:00"))
  await shell.page.goto(`${shell.productionUrl}/#overview`)
  const upcoming = shell.page.getByRole("region", { name: "Upcoming bills and subscriptions", exact: true })
  await expect(upcoming.getByRole("listitem")).toHaveCount(5)
  await expect(upcoming).toContainText("Nearest five from 2026-12-20 through 2027-02-28")
  const nearestNames = first.upcoming_estimates.slice(0, 5).map(row =>
    `Fictional extension bill ${String(row.obligation_id - 1).padStart(2, "0")}`)
  for (const name of nearestNames) await expect(upcoming.getByRole("link", { name, exact: true })).toBeVisible()
  await shell.page.getByLabel("Month", { exact: true }).fill("2025-01")
  await expect(upcoming.getByRole("listitem")).toHaveCount(5)
  await expect(upcoming).toContainText("Nearest five from 2026-12-20")
  await shell.page.goto(`${shell.productionUrl}/#recurring`)
  await shell.page.getByLabel("Forecast month", { exact: true }).fill("2026-12")
  const bills = shell.page.getByRole("region", { name: "Confirmed bills", exact: true })
  await expect(bills.getByRole("button")).toHaveCount(20)
  await shell.page.getByRole("button", { name: "Next obligations", exact: true }).click()
  await expect(bills.getByRole("button")).toHaveCount(5)
  await shell.page.getByText(/^Unconfirmed suggestions \(/).click()
  const suggestions = shell.page.getByRole("region", { name: "Unconfirmed recurring suggestions", exact: true })
  await expect(suggestions.getByRole("button")).toHaveCount(20)
  await shell.page.getByRole("button", { name: "Next suggestions", exact: true }).click()
  await expect(suggestions.getByRole("button")).toHaveCount(5)
  const schedule = shell.page.getByRole("region", { name: "Scheduled obligations", exact: true })
  await expect(schedule.getByRole("listitem")).toHaveCount(20)
  await shell.page.getByRole("button", { name: "Next scheduled payments", exact: true }).click()
  await expect(shell.page.getByText("150 scheduled occurrences · offset 20", { exact: true })).toBeVisible()
  expect(await savedTransactions(shell)).toEqual(ledger)
})
