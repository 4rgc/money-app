import { test, expect } from "./fixtures"
import {
  allContributions, assertReceipt, dashboard, getJson, operationId, post, postJson, savedTransactions, seedPlanningRows,
  type PlanningReceipt, type PlanningWorkspace,
} from "./planning-helpers"

type Obligation = {
  id: number; revision: number; name: string; section: string; cadence: string; amount_cents: number
  anchor_date: string; category: string; status: string; transaction_ids: number[]
}
type RecurringSnapshot = {
  month: string; bills: Obligation[]; subscriptions: Obligation[]
  candidates: { name: string; account: string; category: string; cadence: string; transaction_ids: number[]; reason: string }[]
  upcoming_estimates: {
    obligation_id: number; name: string; date: string; amount_cents: number
    status: string; coverage: string; transaction_ids: number[]
  }[]
}
const recurring = (shell: PlanningWorkspace, month: string) =>
  getJson<RecurringSnapshot>(shell, `/api/recurring?month=${month}`)

function obligationPayload(changes: Record<string, unknown> = {}) {
  return {
    id: null, expected_revision: 0, operation_id: operationId(), name: "Fictional monthly bill",
    section: "bill", cadence: "monthly", amount_cents: 1200, anchor_date: "2026-01-31",
    category: "Utilities", status: "active", transaction_ids: [], ...changes,
  }
}

test("manual monthly and yearly obligations retain original month-end and leap-day anchors without booking estimates", async ({ shell }) => {
  const before = await savedTransactions(shell)
  const monthlyPayload = obligationPayload()
  const monthly = await postJson<{ result: Obligation; receipt: PlanningReceipt<Obligation> }>(shell, "/api/recurring", monthlyPayload)
  assertReceipt(monthly.receipt, "recurring", monthlyPayload, monthly.result)
  const annualPayload = obligationPayload({
    name: "Fictional leap subscription", section: "subscription", cadence: "yearly",
    amount_cents: 100, anchor_date: "2024-02-29", category: "Entertainment",
  })
  const annual = await postJson<{ result: Obligation }>(shell, "/api/recurring", annualPayload)
  for (const [month, date] of [["2026-02", "2026-02-28"], ["2026-03", "2026-03-31"], ["2028-02", "2028-02-29"]]) {
    const result = await recurring(shell, month)
    expect(result.bills.find(item => item.id === monthly.result.id)?.anchor_date).toBe("2026-01-31")
    expect(result.upcoming_estimates.find(item => item.obligation_id === monthly.result.id))
      .toMatchObject({ date, status: "estimate", amount_cents: 1200, coverage: "unverified", transaction_ids: [] })
  }
  for (const [month, date] of [["2025-02", "2025-02-28"], ["2028-02", "2028-02-29"]]) {
    const result = await recurring(shell, month)
    expect(result.subscriptions.find(item => item.id === annual.result.id)?.anchor_date).toBe("2024-02-29")
    expect(result.upcoming_estimates.find(item => item.obligation_id === annual.result.id))
      .toMatchObject({ date, status: "estimate", amount_cents: 100 })
  }
  expect((await recurring(shell, "2026-03")).upcoming_estimates.some(item => item.obligation_id === annual.result.id)).toBe(false)
  await postJson(shell, "/api/recurring", obligationPayload({
    id: monthly.result.id, expected_revision: 1, status: "paused",
  }))
  const paused = await recurring(shell, "2026-04")
  expect(paused.bills.find(item => item.id === monthly.result.id)?.status).toBe("paused")
  expect(paused.upcoming_estimates.some(item => item.obligation_id === monthly.result.id)).toBe(false)
  expect(await savedTransactions(shell)).toEqual(before)
  expect((await dashboard(shell, "2026-03")).trend.at(-1)?.total_cents).toBeNull()
})

test("only conservative consecutive exact-scope evidence suggests recurrence and never auto-confirms", async ({ shell }) => {
  const rows = await seedPlanningRows(shell, [
    ...["01", "02", "03"].map(month => ({
      date: `2026-${month}-15`, description: "Fictional exact monthly service", amount: "-10.00", category: "Utilities",
    })),
    ...["2025", "2026"].map(year => ({
      date: `${year}-07-31`, description: "Fictional exact yearly insurance", amount: "-120.00", category: "Other",
    })),
    ...["01", "03", "04"].map(month => ({
      date: `2026-${month}-15`, description: "Fictional missing February", amount: "-10.00", category: "Utilities",
    })),
    ...["01", "02", "03"].flatMap(month => [
      { date: `2026-${month}-15`, description: "Fictional ambiguous service", amount: "-10.00", category: "Utilities" },
      { date: `2026-${month}-15`, description: "Fictional ambiguous service", amount: "-10.00", category: "Utilities" },
    ]),
    ...["01", "02", "03"].map((month, index) => ({
      date: `2026-${month}-15`, description: "Fictional changed price", amount: index === 2 ? "-20.00" : "-10.00", category: "Utilities",
    })),
    { date: "2026-07-31", description: "Fictional single annual charge", amount: "-120.00", category: "Other" },
  ])
  const before = await savedTransactions(shell)
  const result = await recurring(shell, "2026-08")
  expect(result.bills).toEqual([])
  expect(result.subscriptions).toEqual([])
  expect(result.upcoming_estimates).toEqual([])
  expect(result.candidates.map(item => item.name).sort()).toEqual([
    "Fictional exact monthly service", "Fictional exact yearly insurance",
  ])
  const monthly = result.candidates.find(item => item.name === "Fictional exact monthly service")
  expect(monthly).toMatchObject({
    cadence: "monthly", account: "Fictional planning card", category: "Utilities",
    transaction_ids: rows.filter(item => item.description === "Fictional exact monthly service").map(item => item.id),
  })
  expect(monthly?.reason).toMatch(/consecutive|calendar/i)
  expect(result.candidates.find(item => item.name === "Fictional exact yearly insurance")?.cadence).toBe("yearly")
  expect(await savedTransactions(shell)).toEqual(before)
})

test("annual hundred-cent charge is replaced once by an exact twelve-month prorated schedule with source evidence", async ({ shell }) => {
  const [charge] = await seedPlanningRows(shell, [
    { date: "2026-07-31", description: "Fictional annual cent bill", amount: "-1.00", category: "Other" },
  ])
  const before = await savedTransactions(shell)
  const sourceBefore = await getJson(shell, `/api/transactions/source?id=${charge.id}`)
  const payload = obligationPayload({
    name: charge.description, cadence: "yearly", amount_cents: 100,
    anchor_date: charge.date, category: "Other", transaction_ids: [charge.id],
  })
  const saved = await postJson<{ result: Obligation }>(shell, "/api/recurring", payload)
  const upcoming = (await recurring(shell, "2026-07")).upcoming_estimates
  expect(upcoming.filter(item => item.obligation_id === saved.result.id)).toEqual([
    expect.objectContaining({ status: "actual", transaction_ids: [charge.id], coverage: "observed_charge" }),
  ])
  const months = [
    "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
    "2027-01", "2027-02", "2027-03", "2027-04", "2027-05", "2027-06",
  ]
  const allocations: number[] = []
  for (const [index, month] of months.entries()) {
    const actual = await dashboard(shell, month)
    expect(actual.total_cents).toBe(index === 0 ? 100 : 0)
    const prorated = await dashboard(shell, month, "prorated")
    allocations.push(prorated.total_cents)
    const evidence = await allContributions(shell, prorated, { category: "Other" })
    expect(evidence.total).toBe(1)
    expect(evidence.items[0]).toMatchObject({
      origin: "annual_allocation", transaction_id: charge.id, source_date: "2026-07-31",
      contribution_cents: index < 4 ? 9 : 8,
    })
  }
  expect(allocations).toEqual([9, 9, 9, 9, 8, 8, 8, 8, 8, 8, 8, 8])
  expect(allocations.reduce((sum, value) => sum + value, 0)).toBe(100)
  expect((await dashboard(shell, "2027-07", "prorated")).total_cents).toBe(0)
  expect(await savedTransactions(shell)).toEqual(before)
  expect(await getJson(shell, `/api/transactions/source?id=${charge.id}`)).toEqual(sourceBefore)
  expect((await post(shell, "/api/recurring", obligationPayload({ ...payload, operation_id: operationId() }))).status()).toBe(409)
})
