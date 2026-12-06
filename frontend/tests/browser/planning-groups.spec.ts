import { test, expect } from "./fixtures"
import {
  allContributions, dashboard, getJson, operationId, postJson, savedTransactions, seedPlanningRows,
} from "./planning-helpers"

type Group = { id: number; revision: number; name: string; start_year: number; planned_cents: number; complete: boolean }

test("irregular plan preserves actual categories and exposes only its remainder as source-free planning evidence", async ({ shell }) => {
  await seedPlanningRows(shell, [
    { date: "2026-12-01", description: "Fictional trip dining", amount: "-1.00", category: "Dining", irregular: true, group_name: "Fictional winter trip" },
    { date: "2027-01-02", description: "Fictional trip room", amount: "-1.00", category: "Home", irregular: true, group_name: "Fictional winter trip" },
  ])
  const before = await savedTransactions(shell)
  const payload = {
    id: null, expected_revision: 0, operation_id: operationId(),
    name: "Fictional winter trip", start_year: 2026, planned_cents: 300, complete: false,
  }
  const saved = await postJson<{ result: Group }>(shell, "/api/plans/groups", payload)
  const annual: number[] = []
  const categoryTotals = { Dining: 0, Home: 0, Unallocated: 0 }
  for (let index = 0; index < 12; index += 1) {
    const month = `2026-${String(index + 1).padStart(2, "0")}`
    const snapshot = await dashboard(shell, month, "prorated", true)
    annual.push(snapshot.total_cents)
    const remainder = await allContributions(shell, snapshot, { category: "Unallocated" })
    expect(remainder.total_cents).toBeGreaterThanOrEqual(0)
    categoryTotals.Unallocated += remainder.total_cents ?? 0
    expect(remainder.items).toEqual([
      expect.objectContaining({
        origin: "unallocated_plan", category: null, transaction_id: null,
        source_date: null, account: null, description: payload.name,
      }),
    ])
    const dining = await allContributions(shell, snapshot, { category: "Dining" })
    const home = await allContributions(shell, snapshot, { category: "Home" })
    categoryTotals.Dining += dining.total_cents ?? 0
    categoryTotals.Home += home.total_cents ?? 0
    expect(dining.items.every(item => item.origin === "group_allocation" && item.transaction_id !== null)).toBe(true)
    expect(home.items.every(item => item.origin === "group_allocation" && item.transaction_id !== null)).toBe(true)
    expect((dining.total_cents ?? 0) + (home.total_cents ?? 0) + (remainder.total_cents ?? 0)).toBe(snapshot.total_cents)
    expect((await dashboard(shell, month, "prorated")).total_cents).toBe(0)
  }
  expect(annual).toEqual(Array(12).fill(25))
  expect(categoryTotals).toEqual({ Dining: 100, Home: 100, Unallocated: 100 })
  expect((await dashboard(shell, "2027-01", "actual", true)).total_cents).toBe(100)
  expect((await dashboard(shell, "2027-01", "prorated", true)).total_cents).toBe(0)
  await postJson(shell, "/api/plans/groups", {
    ...payload, id: saved.result.id, expected_revision: saved.result.revision, operation_id: operationId(), complete: true,
  })
  const completedMonths: number[] = []
  for (let number = 1; number <= 12; number += 1) {
    const completed = await dashboard(shell, `2026-${String(number).padStart(2, "0")}`, "prorated", true)
    expect((await allContributions(shell, completed, { category: "Unallocated" })).items).toEqual([])
    completedMonths.push(completed.total_cents)
  }
  expect(completedMonths).toEqual([17, 17, 17, 17, 17, 17, 17, 17, 16, 16, 16, 16])
  expect(await savedTransactions(shell)).toEqual(before)
  expect((await getJson<{ groups: Group[] }>(shell, "/api/plans/groups")).groups).toEqual([
    expect.objectContaining({ id: saved.result.id, complete: true, revision: 2 }),
  ])
})
