import { test, expect } from "./fixtures"
import {
  assertReceipt, dashboard, getJson, operationId, post, postJson, savedTransactions, saveBudget,
  type BudgetSnapshot, type PlanningReceipt,
} from "./planning-helpers"

test("future budget distinguishes unset income, untargeted category and explicit zero without booking money", async ({ shell }) => {
  const empty = await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")
  expect(empty).toMatchObject({
    month: "2027-01", revision: 0, planned_income_cents: null, category_targets: {},
    target_total_cents: 0, planned_capacity_cents: null,
  })
  const ledger = await savedTransactions(shell)
  const first = await saveBudget(shell, "2027-01", 0, { Dining: 0, Groceries: 60001 })
  expect(first.result).toMatchObject({
    revision: 1, category_targets: { Dining: 0, Groceries: 60001 },
    target_total_cents: 60001, planned_income_cents: null, planned_capacity_cents: null,
  })
  expect(Object.hasOwn(first.result.category_targets, "Transportation")).toBe(false)
  const second = await saveBudget(shell, "2027-01", 1, { Dining: 0, Groceries: 60001 }, 650000)
  expect(second.result).toMatchObject({ revision: 2, target_total_cents: 60001, planned_capacity_cents: 589999 })
  expect(await savedTransactions(shell)).toEqual(ledger)
  expect((await dashboard(shell, "2027-01")).trend.at(-1)?.total_cents).toBeNull()
  expect((await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-02")).revision).toBe(0)
})

test("budget revisions and copied source revisions reject competing saves atomically", async ({ shell }) => {
  const source = (await saveBudget(shell, "2026-12", 0, { Dining: 12345 }, 400000)).result
  const destination = (await saveBudget(shell, "2027-01", 0, { Groceries: 54321 })).result
  const copyPayload = {
    month: "2027-01", expected_revision: destination.revision, operation_id: operationId(),
    planned_income_cents: source.planned_income_cents, category_targets: source.category_targets,
    copy_from: { month: source.month, revision: source.revision },
  }
  expect(await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")).toEqual(destination)
  await saveBudget(shell, "2026-12", source.revision, { Dining: 23456 })
  expect((await post(shell, "/api/budgets", copyPayload)).status()).toBe(409)
  expect(await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")).toEqual(destination)
  expect(await getJson(shell, `/api/planning/operations?operation_id=${copyPayload.operation_id}`))
    .toEqual({ status: "absent", receipt: null })
  const updated = (await saveBudget(shell, "2027-01", destination.revision, { Shopping: 77 })).result
  const stale = await post(shell, "/api/budgets", {
    ...copyPayload, operation_id: operationId(), copy_from: undefined,
  })
  expect(stale.status()).toBe(409)
  expect(await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")).toEqual(updated)
})

test("exact budget receipts survive restart, never acknowledge equal values or accept token reuse", async ({ shell }) => {
  const payload = {
    month: "2027-01", expected_revision: 0, operation_id: operationId(),
    planned_income_cents: null, category_targets: { Dining: 2500 },
  }
  const saved = await postJson<{ result: BudgetSnapshot; receipt: PlanningReceipt<BudgetSnapshot> }>(shell, "/api/budgets", payload)
  assertReceipt(saved.receipt, "budget", payload, saved.result)
  await shell.restartBackend()
  expect(await getJson(shell, `/api/planning/operations?operation_id=${payload.operation_id}`))
    .toEqual({ status: "saved", receipt: saved.receipt })
  expect(await getJson(shell, `/api/planning/operations?operation_id=${operationId()}`))
    .toEqual({ status: "absent", receipt: null })
  expect((await post(shell, "/api/budgets", payload)).status()).toBe(409)
  expect((await post(shell, "/api/budgets", { ...payload, category_targets: { Dining: 3000 } })).status()).toBe(409)
  expect(await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")).toEqual(saved.result)
})

test("invalid budget money, categories and input fields leave the entire saved plan unchanged", async ({ shell }) => {
  const before = (await saveBudget(shell, "2027-01", 0, { Groceries: 123 })).result
  const valid = {
    month: "2027-01", expected_revision: before.revision, operation_id: operationId(),
    planned_income_cents: null, category_targets: { Groceries: 456 },
  }
  for (const invalid of [
    { category_targets: { Dining: -1 } },
    { category_targets: { Dining: 0.5 } },
    { category_targets: { Dining: true } },
    { category_targets: { Dining: Number.MAX_SAFE_INTEGER + 1 } },
    { category_targets: { Dining: Number.MAX_SAFE_INTEGER, Groceries: 1 } },
    { category_targets: { Invented: 1 } },
    { planned_income_cents: -1 },
    { planned_income_cents: false },
    { month: "2027-13" },
    { unexpected: true },
  ]) {
    const payload = { ...valid, operation_id: operationId(), ...invalid }
    expect((await post(shell, "/api/budgets", payload)).status(), JSON.stringify(invalid)).toBe(400)
    expect(await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")).toEqual(before)
    expect(await getJson(shell, `/api/planning/operations?operation_id=${payload.operation_id}`))
      .toEqual({ status: "absent", receipt: null })
  }
})
