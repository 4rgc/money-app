import { test, expect } from "./fixtures"
import {
  allContributions, assertReceipt, dashboard, getJson, operationId, post, postJson,
  savedTransactions, seedPlanningRows, updateReview,
  type PlanningReceipt, type PlanningWorkspace, type SavedTransaction,
} from "./planning-helpers"

type Allocation = { expense_transaction_id: number; expected_review_version: number; amount_cents: number }
type AllocationPayload = {
  incoming_transaction_id: number
  expected_review_version: number
  expected_revision: number
  operation_id: string
  allocations: Allocation[]
  remainder_kind: "expense"
}
type AllocationResult = {
  incoming_transaction_id: number
  revision: number
  remainder_kind: string
  allocations: { expense_transaction_id: number; amount_cents: number }[]
}
type SavedAllocation = { result: AllocationResult; receipt: PlanningReceipt<AllocationResult> }

function payload(incoming: SavedTransaction, allocations: Allocation[], revision = 0): AllocationPayload {
  return {
    incoming_transaction_id: incoming.id, expected_review_version: incoming.review_version,
    expected_revision: revision, operation_id: operationId(), allocations, remainder_kind: "expense",
  }
}

function allocate(original: SavedTransaction, cents: number): Allocation {
  return { expense_transaction_id: original.id, expected_review_version: original.review_version, amount_cents: cents }
}

async function saveAllocation(shell: PlanningWorkspace, submitted: AllocationPayload) {
  const saved = await postJson<SavedAllocation>(shell, "/api/reimbursements", submitted)
  expect(saved.result).toMatchObject({
    incoming_transaction_id: submitted.incoming_transaction_id,
    revision: submitted.expected_revision + 1, remainder_kind: submitted.remainder_kind,
    allocations: submitted.allocations.map(({ expense_transaction_id, amount_cents }) => ({
      expense_transaction_id, amount_cents,
    })),
  })
  assertReceipt(saved.receipt, "reimbursement", submitted, saved.result)
  expect(await getJson(shell, `/api/planning/operations?operation_id=${submitted.operation_id}`))
    .toEqual({ status: "saved", receipt: saved.receipt })
  expect(await getJson(shell, `/api/planning/operations?operation_id=${operationId()}`))
    .toEqual({ status: "absent", receipt: null })
  return saved
}

async function immutableEvidence(shell: PlanningWorkspace) {
  const transactions = await savedTransactions(shell)
  return {
    transactions: transactions.map(({ id, date, description, account, amount_cents }) => ({
      id, date, description, account, amount_cents,
    })),
    sources: await Promise.all(transactions.map(row => getJson(shell, `/api/transactions/source?id=${row.id}`))),
  }
}

async function reportedCategories(shell: PlanningWorkspace, month: string, includeIrregular = true, basis = "actual") {
  const report = await dashboard(shell, month, basis, includeIrregular)
  const contributions = await allContributions(shell, report)
  expect(contributions.total_cents).toBe(report.total_cents)
  return {
    total_cents: report.total_cents,
    categories: Object.fromEntries(report.categories.map(row => [row.category, row.total_cents])),
  }
}

test("partial reimbursement moves only allocated cents to the original month and category, and explicit unlink restores posted attribution", async ({ shell }) => {
  const [original, incoming] = await seedPlanningRows(shell, [
    { date: "2026-01-10", description: "Fictional original Dining expense", amount: "-2.00", category: "Dining" },
    { date: "2026-02-10", description: "Fictional later partial refund", amount: "1.50", kind: "expense", category: "Other" },
  ])
  const evidence = await immutableEvidence(shell)
  expect(await reportedCategories(shell, "2026-01")).toEqual({ total_cents: 200, categories: { Dining: 200 } })
  expect(await reportedCategories(shell, "2026-02")).toEqual({ total_cents: -150, categories: { Other: -150 } })
  const submitted = payload(incoming, [allocate(original, 100)])
  const saved = await saveAllocation(shell, submitted)
  const january = await reportedCategories(shell, "2026-01")
  const february = await reportedCategories(shell, "2026-02")
  expect(january).toEqual({ total_cents: 100, categories: { Dining: 100 } })
  expect(february).toEqual({ total_cents: -50, categories: { Other: -50 } })
  expect(january.total_cents + february.total_cents).toBe(50)
  const januaryReport = await dashboard(shell, "2026-01")
  const attributed = await allContributions(shell, januaryReport, { category: "Dining" })
  expect(attributed.items).toEqual(expect.arrayContaining([
    expect.objectContaining({
      origin: "reimbursement", transaction_id: incoming.id, source_date: incoming.date,
      report_month: "2026-01", category: "Dining", irregular: false, contribution_cents: -100,
    }),
  ]))
  expect(await immutableEvidence(shell)).toEqual(evidence)
  await shell.restartBackend()
  expect(await getJson(shell, `/api/planning/operations?operation_id=${submitted.operation_id}`))
    .toEqual({ status: "saved", receipt: saved.receipt })
  expect(await reportedCategories(shell, "2026-01")).toEqual(january)
  expect(await reportedCategories(shell, "2026-02")).toEqual(february)
  const currentIncoming = (await savedTransactions(shell)).find(row => row.id === incoming.id)
  if (!currentIncoming) throw new Error("Fictional incoming transaction disappeared")
  await saveAllocation(shell, payload(currentIncoming, [], saved.result.revision))
  expect(await reportedCategories(shell, "2026-01")).toEqual({ total_cents: 200, categories: { Dining: 200 } })
  expect(await reportedCategories(shell, "2026-02")).toEqual({ total_cents: -150, categories: { Other: -150 } })
  expect((await savedTransactions(shell)).find(row => row.id === incoming.id)?.kind).toBe("expense")
  expect(await immutableEvidence(shell)).toEqual(evidence)
})

test("invalid capacity and stale reimbursement baselines reject atomically without changing allocations or report contributions", async ({ shell }) => {
  const [original, firstIncoming, secondIncoming, spareOriginal] = await seedPlanningRows(shell, [
    { date: "2026-01-10", description: "Fictional capacity original", amount: "-2.00", category: "Dining" },
    { date: "2026-02-10", description: "Fictional first allocation refund", amount: "1.50", kind: "expense", category: "Other" },
    { date: "2026-03-10", description: "Fictional competing refund", amount: "2.00", kind: "expense", category: "Other" },
    { date: "2026-01-11", description: "Fictional separately editable original", amount: "-0.90", category: "Home" },
  ])
  const evidence = await immutableEvidence(shell)
  const first = await saveAllocation(shell, payload(firstIncoming, [allocate(original, 100)]))
  const capturedIncoming = (await savedTransactions(shell)).find(row => row.id === secondIncoming.id)
  const capturedOriginal = (await savedTransactions(shell)).find(row => row.id === spareOriginal.id)
  if (!capturedIncoming || !capturedOriginal) throw new Error("Missing fictional allocation baselines")

  const state = async () => ({
    transactions: await savedTransactions(shell),
    allocations: await getJson(shell, "/api/reimbursements"),
    reports: await Promise.all(["2026-01", "2026-02", "2026-03"].map(month => reportedCategories(shell, month))),
  })
  const rejectUnchanged = async (submitted: AllocationPayload, status: number) => {
    const before = await state()
    expect((await post(shell, "/api/reimbursements", submitted)).status()).toBe(status)
    expect(await state()).toEqual(before)
    expect(await immutableEvidence(shell)).toEqual(evidence)
    expect(await getJson(shell, `/api/planning/operations?operation_id=${submitted.operation_id}`))
      .toEqual({ status: "absent", receipt: null })
  }

  await rejectUnchanged(payload(capturedIncoming, [allocate(original, 150)]), 400)
  await rejectUnchanged(payload(capturedIncoming, [allocate(original, 201)]), 400)
  for (const amount of [-1, 0, 0.5, true]) {
    const invalid = payload(capturedIncoming, [allocate(original, 1)])
    await rejectUnchanged({
      ...invalid,
      allocations: [{ ...invalid.allocations[0], amount_cents: amount as number }],
    }, 400)
  }
  await rejectUnchanged(payload(capturedIncoming, [{
    expense_transaction_id: Number.MAX_SAFE_INTEGER, expected_review_version: 0, amount_cents: 1,
  }]), 409)
  const currentFirstIncoming = (await savedTransactions(shell)).find(row => row.id === firstIncoming.id)
  if (!currentFirstIncoming) throw new Error("Missing saved fictional refund")
  await rejectUnchanged(payload(currentFirstIncoming, [], first.result.revision - 1), 409)

  await updateReview(shell, capturedIncoming, { category: "Utilities" })
  await rejectUnchanged(payload(capturedIncoming, [allocate(capturedOriginal, 1)]), 409)
  await updateReview(shell, capturedOriginal, { category: "Health" })
  const freshIncoming = (await savedTransactions(shell)).find(row => row.id === capturedIncoming.id)
  if (!freshIncoming) throw new Error("Missing updated fictional refund")
  await rejectUnchanged(payload(freshIncoming, [allocate(capturedOriginal, 1)]), 409)
  expect(await getJson(shell, `/api/planning/operations?operation_id=${first.receipt.operation_id}`))
    .toEqual({ status: "saved", receipt: first.receipt })
})

test("one incoming refund splits across original months, categories and regularity without double counting, including later group proration", async ({ shell }) => {
  const [regular, irregular, incoming] = await seedPlanningRows(shell, [
    { date: "2026-01-10", description: "Fictional regular original", amount: "-1.00", category: "Dining" },
    { date: "2026-02-10", description: "Fictional irregular original", amount: "-2.00", category: "Shopping", irregular: true, group_name: "Fictional allocated trip" },
    { date: "2026-03-10", description: "Fictional shared refund", amount: "1.50", kind: "expense", category: "Other" },
  ])
  const evidence = await immutableEvidence(shell)
  await saveAllocation(shell, payload(incoming, [allocate(regular, 50), allocate(irregular, 100)]))
  for (const basis of ["actual", "prorated"]) {
    const january = await reportedCategories(shell, "2026-01", true, basis)
    const february = await reportedCategories(shell, "2026-02", true, basis)
    const march = await reportedCategories(shell, "2026-03", true, basis)
    expect(january).toEqual({ total_cents: 50, categories: { Dining: 50 } })
    expect(february).toEqual({ total_cents: 100, categories: { Shopping: 100 } })
    expect(march.total_cents).toBe(0)
    expect(january.total_cents + february.total_cents + march.total_cents).toBe(150)
    expect((await reportedCategories(shell, "2026-01", false, basis)).total_cents).toBe(50)
    expect((await reportedCategories(shell, "2026-02", false, basis)).total_cents).toBe(0)
    expect((await reportedCategories(shell, "2026-03", false, basis)).total_cents).toBe(0)
    const report = await dashboard(shell, "2026-02", basis, true)
    const shopping = await allContributions(shell, report, { category: "Shopping" })
    expect(shopping.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        origin: "reimbursement", transaction_id: incoming.id, source_date: "2026-03-10",
        report_month: "2026-02", category: "Shopping", irregular: true,
        group_name: "Fictional allocated trip", contribution_cents: -100,
      }),
    ]))
  }
  expect((await savedTransactions(shell)).find(row => row.id === incoming.id))
    .toMatchObject({ kind: "expense", amount_cents: 150, date: "2026-03-10", category: "Other" })
  expect(await immutableEvidence(shell)).toEqual(evidence)
  await postJson(shell, "/api/plans/groups", {
    id: null, expected_revision: 0, operation_id: operationId(), name: "Fictional allocated trip",
    start_year: 2026, planned_cents: 200, complete: true,
  })
  let shoppingYear = 0
  let allYear = 0
  for (let number = 1; number <= 12; number += 1) {
    const month = `2026-${String(number).padStart(2, "0")}`
    const report = await dashboard(shell, month, "prorated", true)
    const shopping = await allContributions(shell, report, { category: "Shopping" })
    shoppingYear += shopping.total_cents ?? 0
    allYear += report.total_cents
    expect(shopping.items.every(item => item.irregular && item.origin === "group_allocation")).toBe(true)
    expect((await allContributions(shell, report, { category: "Unallocated" })).items).toEqual([])
    expect((await dashboard(shell, month, "prorated")).total_cents).toBe(number === 1 ? 50 : 0)
  }
  expect(shoppingYear).toBe(100)
  expect(allYear).toBe(150)
  expect((await dashboard(shell, "2026-02", "actual", true)).total_cents).toBe(100)
  expect((await dashboard(shell, "2026-03", "actual", true)).total_cents).toBe(0)
  expect(await immutableEvidence(shell)).toEqual(evidence)
})
