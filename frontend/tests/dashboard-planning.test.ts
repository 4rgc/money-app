import assert from "node:assert/strict"
import { test } from "node:test"
import { createHash } from "node:crypto"
import { parseDashboard, parseContributions, type Dashboard } from "../src/lib/api/dashboard.ts"
import { parseBudget, parseReceipt, payloadHash, receiptMatches, type Budget, type BudgetPayload } from "../src/lib/api/planning.ts"
import { createDashboardClient } from "../src/lib/api/dashboard-client.ts"
import { createPlanningClient } from "../src/lib/api/planning-client.ts"
import { OverviewSessionStore } from "../src/features/overview/session-store.ts"
import { BudgetsSessionStore } from "../src/features/budgets/session-store.ts"
import { budgetPayload, draftFromBudget } from "../src/features/budgets/model.ts"
import type { ApiResult } from "../src/lib/api/transport.ts"

const scope = { month: "2026-11", include_irregular: false, basis: "actual" as const }
const months = ["2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]
function dashboard() {
  return { scope, snapshot_id: "fictional-snapshot", workspace_id: "fictional-workspace", total_cents: -40,
    categories: [{ category: "Dining", total_cents: -40, previous_total_cents: null, difference_cents: null, percent_change: null }], unallocated_plan_cents: 0, top_merchants: [],
    comparison: { previous_month: "2026-10", difference_cents: -40, percent_change: null, comparable: false },
    trend: months.map(month => ({ month, total_cents: month === "2026-11" ? -40 : null,
      observed_total_cents: month === "2026-11" ? -40 : 0, coverage: month === "2026-11" ? "observed" : "no_observations" })),
    category_trends: [{ category: "Dining", months: months.map(month => ({ month, total_cents: month === "2026-11" ? -40 : null,
      observed_total_cents: month === "2026-11" ? -40 : 0, coverage: month === "2026-11" ? "observed" : "no_observations" })) }],
    coverage: { incomplete: true, calendar_coverage_verified: false, unreviewed_count: 0, omitted_count: 0,
      unknown_import_count: 0, paypal_unresolved_count: 0, paypal_overlap_count: 0 },
    available_months: ["2026-11"], latest_observed_month: "2026-11" }
}
const budget = (selected = "2027-01", revision = 0): Budget => ({
  month: selected, revision, planned_income_cents: null, category_targets: {},
  target_total_cents: 0, planned_capacity_cents: null,
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { resolve, promise }
}
async function receipt(payload: BudgetPayload) {
  const total = Object.values(payload.category_targets).reduce((sum, value) => sum + value, 0)
  const result = { month: payload.month, revision: payload.expected_revision + 1,
    planned_income_cents: payload.planned_income_cents, category_targets: payload.category_targets,
    target_total_cents: total, planned_capacity_cents: payload.planned_income_cents === null ? null : payload.planned_income_cents - total }
  return { operation_id: payload.operation_id, kind: "budget" as const, payload_hash: await payloadHash(payload), result }
}
function planningFixture() {
  const calls: BudgetPayload[] = []
  const api: ReturnType<typeof createPlanningClient> = {
    budget: async selected => ({ status: "ok", value: budget(selected) }),
    saveBudget: async payload => {
      calls.push(payload)
      const saved = await receipt(payload)
      return { status: "ok", value: { budget: parseBudget(saved.result), receipt: saved } }
    },
    operation: async () => ({ status: "ok", value: { status: "absent", receipt: null } }),
  }
  const store = new BudgetsSessionStore(api)
  store.setMonth("2027-01")
  return { api, store, calls }
}
test("dashboard validates exact signed conservation, planning remainder, unknown versus zero", () => {
  const source = dashboard()
  assert.equal(parseDashboard(source).total_cents, -40)
  assert.throws(() => parseDashboard({ ...source, total_cents: 40 }))
  assert.throws(() => parseDashboard({ ...source, categories: [...source.categories, ...source.categories], total_cents: -80 }))
  const planned = parseDashboard({ ...source, total_cents: 160, unallocated_plan_cents: 200 })
  assert.equal(planned.unallocated_plan_cents, 200)
  const gap = parseDashboard(source)
  assert.equal(gap.trend[0].total_cents, null)
  assert.throws(() => parseDashboard({ ...source, total_cents: Number.MAX_SAFE_INTEGER + 1 }))
  assert.throws(() => parseDashboard({ ...source, comparison: { ...source.comparison, percent_change: Infinity } }))
})
test("contributions permit real planning records without fabricated transaction IDs", () => {
  const source = { snapshot_id: "fictional", scope: { month: "2027-01", regularity: "all", basis: "prorated", category: "Unallocated", merchant: null },
    total: 1, total_cents: 9, offset: 0, limit: 20, items: [{ contribution_id: "plan:1:1", contribution_cents: 9,
      report_month: "2027-01", category: null, irregular: true, origin: "unallocated_plan", transaction_id: null, source_date: null, description: "Fictional trip", account: null }] }
  assert.equal(parseContributions(source).items[0].transaction_id, null)
  assert.throws(() => parseContributions({ ...source, total: 0 }))
})
test("budget optional zero is distinct from absent; invalid exact cents and capacity fail", () => {
  const draft = draftFromBudget(budget())
  draft.targets.Dining = "0"; draft.targets.Groceries = "12.34"
  const payload = budgetPayload("2027-01", draft, "a".repeat(32))!
  assert.deepEqual(payload.category_targets, { Dining: 0, Groceries: 1234 })
  assert.equal(payload.planned_income_cents, null)
  for (const input of ["-0.01", "1.001", "1e3", "NaN", "900719925474099.99"]) {
    assert.equal(budgetPayload("2027-01", { ...draft, income: input }, "a".repeat(32)), null)
  }
  assert.throws(() => parseBudget({ ...budget(), planned_capacity_cents: 0 }))
  assert.throws(() => parseBudget({ ...budget(), category_targets: { Mystery: 0 } }))
})
test("planning receipts bind exact canonical submitted payload, not equal values alone", async () => {
  const payload: BudgetPayload = { month: "2027-01", expected_revision: 0, operation_id: "a".repeat(32), planned_income_cents: null, category_targets: { Dining: 0, Groceries: 1234 } }
  const saved = await receipt(payload)
  const expectedHash = createHash("sha256").update('{"category_targets":{"Dining":0,"Groceries":1234},"expected_revision":0,"month":"2027-01","operation_id":"' + "a".repeat(32) + '","planned_income_cents":null}').digest("hex")
  assert.equal(saved.payload_hash, expectedHash)
  assert.equal(receiptMatches(saved, payload, expectedHash), true)
  assert.equal(receiptMatches({ ...saved, operation_id: "b".repeat(32) }, payload, expectedHash), false)
  assert.equal(receiptMatches({ ...saved, payload_hash: "c".repeat(64) }, payload, expectedHash), false)
  assert.throws(() => parseReceipt({ ...saved, payload_hash: "fake" }))
})
test("API boundaries reject mismatched scope and save acknowledgement without retries", async () => {
  let response: unknown = dashboard(), count = 0
  const fetcher: typeof fetch = async input => {
    count++
    const result = new Response(JSON.stringify(response), { headers: { "Content-Type": "application/json" } })
    Object.defineProperty(result, "url", { value: `http://127.0.0.1${String(input)}` })
    return result
  }
  const reports = createDashboardClient({ fetcher })
  assert.equal((await reports.dashboard(scope)).status, "ok")
  assert.equal((await reports.dashboard({ ...scope, month: "2026-12" })).status, "failed")
  const client = createPlanningClient({ fetcher })
  const payload = budgetPayload("2027-01", draftFromBudget(budget()), "a".repeat(32))!
  const saved = await receipt(payload)
  response = { result: saved.result, receipt: { ...saved, operation_id: "b".repeat(32) } }
  const before = count
  assert.equal((await client.saveBudget(payload)).status, "uncertain")
  assert.equal(count - before, 1)
})
test("budget draft survives month changes and copy preview never writes", async () => {
  const { api, store, calls } = planningFixture()
  await store.load()
  store.edit({ income: "1200.00", targets: { Dining: "50" } })
  store.setMonth("2027-02"); await store.load()
  store.setMonth("2027-01")
  assert.equal(store.entry().draft?.income, "1200.00")
  api.budget = async selected => ({ status: "ok", value: { ...budget(selected, 3), category_targets: { Dining: 0 } } })
  await store.previewCopy()
  assert.equal(store.entry().draft?.income, "1200.00")
  assert.equal(calls.length, 0)
  store.useCopy()
  assert.equal(store.entry().draft?.targets.Dining, "0.00")
  await store.save()
  assert.deepEqual(calls[0].copy_from, { month: "2026-12", revision: 3 })
})
test("late copy response cannot overwrite newer edits", async () => {
  const { api, store } = planningFixture()
  await store.load()
  const pending = deferred<ApiResult<Budget>>()
  api.budget = () => pending.promise
  const copying = store.previewCopy()
  store.edit({ income: "99" })
  pending.resolve({ status: "ok", value: budget("2026-12") }); await copying
  assert.equal(store.entry().copyPreview, null)
  assert.equal(store.entry().draft?.income, "99")
})
test("double saves serialize while later edits survive acknowledgement", async () => {
  const { api, store } = planningFixture()
  await store.load(); store.edit({ income: "100" })
  const pending = deferred<Awaited<ReturnType<typeof api.saveBudget>>>()
  let submitted!: BudgetPayload, calls = 0
  api.saveBudget = payload => { submitted = payload; calls++; return pending.promise }
  const saving = store.save()
  await store.save()
  store.edit({ income: "200" })
  const saved = await receipt(submitted)
  pending.resolve({ status: "ok", value: { budget: parseBudget(saved.result), receipt: saved } }); await saving
  assert.equal(calls, 1)
  assert.equal(store.entry().draft?.income, "200")
  assert.equal(store.entry().saved?.planned_income_cents, 10000)
  assert.equal(store.entry().draft?.expectedRevision, 1)
})
test("unknown budget saves remain locked across navigation and require exact operation recovery", async () => {
  const { api, store } = planningFixture()
  await store.load(); store.edit({ income: "100" })
  let submitted!: BudgetPayload, calls = 0
  api.saveBudget = async payload => { submitted = payload; calls++; return { status: "uncertain", message: "lost reply" } }
  await store.save()
  store.setMonth("2027-02"); await store.load(); store.setMonth("2027-01")
  await store.save()
  assert.equal(calls, 1)
  const saved = await receipt(submitted)
  api.operation = async () => ({ status: "ok", value: { status: "saved", receipt: { ...saved, payload_hash: "f".repeat(64) } } })
  await store.reconcile()
  assert.equal(store.entry().write?.status, "uncertain")
  api.operation = async () => ({ status: "ok", value: { status: "saved", receipt: saved } })
  await store.reconcile()
  assert.equal(store.entry().write, null)
  assert.equal(store.entry().saved?.planned_income_cents, 10000)
  assert.equal(calls, 1)
})
test("conflict preserves budget choices and requires explicit loaded rebase", async () => {
  const { api, store } = planningFixture()
  await store.load(); store.edit({ income: "100" })
  api.saveBudget = async () => ({ status: "conflict", message: "changed" })
  await store.save()
  assert.equal(store.entry().conflict, true)
  api.budget = async selected => ({ status: "ok", value: budget(selected, 2) })
  await store.load()
  assert.equal(store.entry().draft?.income, "100")
  assert.equal(store.entry().draft?.expectedRevision, 0)
  store.rebase()
  assert.equal(store.entry().draft?.expectedRevision, 2)
})
test("Overview late reads cannot relabel a new scope and errors retain labeled loaded scope", async () => {
  const pending = deferred<ApiResult<Dashboard>>()
  const api: ReturnType<typeof createDashboardClient> = {
    dashboard: requested => requested.month === "2026-11" ? pending.promise :
      Promise.resolve({ status: "ok", value: parseDashboard({ ...dashboard(), scope: requested }) }),
    contributions: async () => ({ status: "failed", message: "unavailable", retryable: true }),
  }
  const store = new OverviewSessionStore(api)
  store.setScope(scope)
  store.setScope({ ...scope, month: "2026-12" })
  await new Promise(resolve => setImmediate(resolve))
  pending.resolve({ status: "ok", value: parseDashboard(dashboard()) })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(store.getSnapshot().loaded?.report.scope.month, "2026-12")
  api.dashboard = async () => ({ status: "failed", message: "offline", retryable: true })
  store.setScope({ ...scope, month: "2027-01" })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(store.getSnapshot().loaded?.report.scope.month, "2026-12")
  assert.equal(store.getSnapshot().scope.month, "2027-01")
  assert.equal(store.getSnapshot().error, "offline")
})
