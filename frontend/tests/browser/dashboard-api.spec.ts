import { test, expect } from "./fixtures"
import {
  allContributions, dashboard, getJson, post, savedTransactions, seedPlanningRows, updateReview,
  type ContributionPage,
} from "./planning-helpers"

test("dashboard reconciles signed, zero-net and uncategorized categories without counting non-spending records", async ({ shell }) => {
  await seedPlanningRows(shell, [
    { date: "2026-11-01", description: "Fictional dining charge", amount: "-1.00", category: "Dining" },
    { date: "2026-11-02", description: "Fictional dining refund", amount: "1.40", kind: "expense", category: "Dining" },
    { date: "2026-11-03", description: "Fictional grocery charge", amount: "-0.75", category: "Groceries" },
    { date: "2026-11-04", description: "Fictional grocery refund", amount: "0.75", kind: "expense", category: "Groceries" },
    { date: "2026-11-05", description: "Fictional unknown category", amount: "-0.33" },
    { date: "2026-11-06", description: "Fictional trip", amount: "-3.00", category: "Other", irregular: true },
    { date: "2026-11-07", description: "Fictional deposit", amount: "9.00" },
    { date: "2026-11-08", description: "Fictional trade", amount: "-8.00", kind: "investment" },
    { date: "2026-11-09", description: "Fictional contribution", amount: "-7.00", kind: "contribution" },
  ])
  const before = await savedTransactions(shell)
  for (const basis of ["actual", "prorated"] as const) {
    for (const includeIrregular of [false, true]) {
      const result = await dashboard(shell, "2026-11", basis, includeIrregular)
      expect(result.scope).toEqual({ month: "2026-11", basis, include_irregular: includeIrregular })
      expect(result.total_cents).toBe(includeIrregular ? 293 : -7)
      expect(Object.fromEntries(result.categories.map(item => [item.category, item.total_cents]))).toEqual({
        Dining: -40, Groceries: 0, Uncategorized: 33, ...(includeIrregular ? { Other: 300 } : {}),
      })
      expect(result.categories.reduce((sum, row) => sum + row.total_cents, 0)).toBe(result.total_cents)
      expect(result.coverage).toMatchObject({ calendar_coverage_verified: false, unreviewed_count: 1 })
      const contributions = await allContributions(shell, result)
      expect(contributions.total_cents).toBe(result.total_cents)
      expect(contributions.items.map(item => item.contribution_cents).sort((a, b) => a - b))
        .toEqual([100, -140, 75, -75, 33, ...(includeIrregular ? [300] : [])].sort((a, b) => a - b))
      for (const category of result.categories) {
        const evidence = await allContributions(shell, result, { category: category.category }, 1)
        expect(evidence.total_cents).toBe(category.total_cents)
        expect(evidence.items.every(item => item.category === category.category)).toBe(true)
      }
    }
  }
  expect(await savedTransactions(shell)).toEqual(before)
})

test("twelve calendar months retain unknown gaps and comparisons handle zero and negative prior net", async ({ shell }) => {
  await seedPlanningRows(shell, [
    { date: "2026-09-01", description: "Fictional September charge", amount: "-1.00", category: "Dining" },
    { date: "2026-09-02", description: "Fictional September refund", amount: "1.00", kind: "expense", category: "Dining" },
    { date: "2026-10-01", description: "Fictional October offset", amount: "0.40", kind: "expense", category: "Dining" },
    { date: "2026-11-01", description: "Fictional November charge", amount: "-0.60", category: "Dining" },
  ])
  const october = await dashboard(shell, "2026-10")
  expect(october.comparison).toMatchObject({
    previous_month: "2026-09", difference_cents: -40, percent_change: null, comparable: false,
  })
  const november = await dashboard(shell, "2026-11")
  expect(november.comparison).toEqual({
    previous_month: "2026-10", difference_cents: 100, percent_change: 250, comparable: false,
  })
  expect(november.trend.map(item => item.month)).toEqual([
    "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05",
    "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11",
  ])
  for (const point of november.trend.slice(0, 9)) {
    expect(point).toMatchObject({ total_cents: null, observed_total_cents: 0, coverage: "no_observations" })
  }
  expect(november.trend.slice(-3).map(item => item.total_cents)).toEqual([0, -40, 60])
  expect(november.coverage.calendar_coverage_verified).toBe(false)
  const future = await dashboard(shell, "2027-01")
  expect(future.scope.month).toBe("2027-01")
  expect(future.trend.at(-1)).toMatchObject({ month: "2027-01", total_cents: null, observed_total_cents: 0 })
  expect(future.available_months).toEqual(["2026-09", "2026-10", "2026-11"])
  expect(future.latest_observed_month).toBe("2026-11")
})

test("signed category and opaque merchant pagination preserve identical purchases and reject changed snapshots", async ({ shell }) => {
  await seedPlanningRows(shell, [
    ...Array.from({ length: 23 }, () => ({
      date: "2026-11-03", description: "Fictional identical cafe", amount: "-0.01", category: "Dining",
    })),
    { date: "2026-11-04", description: "Fictional identical cafe", amount: "0.05", kind: "expense", category: "Dining" },
    { date: "2026-11-05", description: "Fictional other cafe", amount: "-0.07", category: "Dining" },
  ])
  const snapshot = await dashboard(shell, "2026-11")
  expect(snapshot.total_cents).toBe(25)
  const category = await allContributions(shell, snapshot, { category: "Dining" })
  expect(category.total).toBe(25)
  expect(category.total_cents).toBe(25)
  const merchant = snapshot.top_merchants.find(item => item.merchant_name === "Fictional identical cafe")
  expect(merchant).toMatchObject({ total_cents: 18, transaction_count: 24 })
  if (!merchant) throw new Error("Missing fictional merchant aggregate")
  const merchantEvidence = await allContributions(shell, snapshot, { merchant: merchant.key }, 5)
  expect(merchantEvidence.total).toBe(24)
  expect(merchantEvidence.total_cents).toBe(merchant.total_cents)
  const first = (await savedTransactions(shell))[0]
  await updateReview(shell, first, { category: "Other" })
  const stale = await shell.api.get(`${shell.productionUrl}/api/dashboard/transactions?${new URLSearchParams({
    month: "2026-11", basis: "actual", regularity: "regular", category: "Dining",
    snapshot_id: snapshot.snapshot_id, offset: "7", limit: "7",
  })}`)
  expect(stale.status()).toBe(409)
  const refreshed = await dashboard(shell, "2026-11")
  expect(refreshed.snapshot_id).not.toBe(snapshot.snapshot_id)
  expect((await allContributions(shell, refreshed, { category: "Dining" })).total_cents).toBe(24)
})

test("dashboard exposes skipped-row coverage even when no transaction was retained in that month", async ({ shell }) => {
  await seedPlanningRows(shell, [
    { date: "2026-10-01", description: "Fictional retained October", amount: "-0.10", category: "Dining" },
    { date: "2026-11-01", description: "Fictional omitted November", amount: "-0.20" },
  ], "Fictional incomplete card", [0])
  const snapshot = await dashboard(shell, "2026-11")
  expect(snapshot.scope.month).toBe("2026-11")
  expect(snapshot.coverage).toMatchObject({ incomplete: true, omitted_count: 1, calendar_coverage_verified: false })
  expect((await allContributions(shell, snapshot)).items).toEqual([])
})

test("dashboard transport requires an explicit valid scope and bounded contribution pagination", async ({ shell }) => {
  for (const query of [
    "", "?month=2026-13", "?month=2026-1", "?month=2026-11&basis=forecast",
    "?month=2026-11&all=maybe", "?month=2026-11&surprise=1",
  ]) {
    const response = await shell.api.get(`${shell.productionUrl}/api/dashboard${query}`)
    expect(response.status(), query).toBe(400)
  }
  for (const extra of ["limit=0", "limit=101", "offset=-1", "regularity=unknown"]) {
    const response = await shell.api.get(`${shell.productionUrl}/api/dashboard/transactions?month=2026-11&${extra}`)
    expect(response.status(), extra).toBe(400)
  }
  const empty = await getJson<ContributionPage>(shell, "/api/dashboard/transactions?month=2026-11&limit=1")
  expect(empty.items).toEqual([])
  const externalWrite = await post(shell, "/api/budgets", {})
  expect(externalWrite.status()).toBe(400)
})
