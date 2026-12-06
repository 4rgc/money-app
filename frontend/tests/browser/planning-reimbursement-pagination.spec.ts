import { test, expect } from "./fixtures"
import { dashboard, getJson, operationId, postJson, savedTransactions, seedPlanningRows } from "./planning-helpers"

test("151 eligible originals remain reachable and saved off-page links retain exact baselines across pagination and browser reload", async ({ shell }) => {
  test.setTimeout(90_000)
  const rows = await seedPlanningRows(shell, [
    ...Array.from({ length: 151 }, (_, index) => ({
      date: "2026-01-10", description: `Fictional paginated original ${String(index + 1).padStart(3, "0")}`,
      amount: "-1.00", category: "Dining",
    })),
    { date: "2026-03-10", description: "Fictional paginated refund", amount: "1.00", kind: "expense", category: "Other" },
  ])
  const original = rows[0], other = rows[150], incoming = rows[151]
  const immutable = (await savedTransactions(shell)).map(({ id, date, description, amount_cents }) => ({ id, date, description, amount_cents }))
  const sources = await Promise.all([original, other, incoming].map(row => getJson(shell, `/api/transactions/source?id=${row.id}`)))
  await postJson(shell, "/api/reimbursements", {
    incoming_transaction_id: incoming.id, expected_review_version: incoming.review_version,
    expected_revision: 0, operation_id: operationId(), allocations: [{
      expense_transaction_id: original.id, expected_review_version: original.review_version, amount_cents: 50,
    }], remainder_kind: "expense",
  })
  const first = await getJson<{
    candidates: { id: number }[]; candidate_total: number
    linked_originals: { id: number; review_version: number; allocated_cents: number }[]
  }>(shell, `/api/reimbursements?incoming_transaction_id=${incoming.id}&offset=0&limit=100`)
  expect(first.candidate_total).toBe(151)
  expect(first.candidates).toHaveLength(100)
  expect(first.candidates.some(row => row.id === original.id)).toBe(false)
  expect(first.linked_originals).toEqual([
    expect.objectContaining({ id: original.id, review_version: original.review_version, allocated_cents: 50 }),
  ])
  await shell.page.goto(`${shell.productionUrl}/#transactions?transaction_id=${incoming.id}`)
  const editor = shell.page.getByRole("region", { name: "Refund and reimbursement allocations", exact: true })
  const originalInput = editor.getByLabel(`Allocate to transaction ${original.id} (CAD)`, { exact: true })
  await expect(originalInput).toHaveValue("0.50")
  await editor.getByLabel(`Allocate to transaction ${other.id} (CAD)`, { exact: true }).fill("0.25")
  for (let offset = 20; offset <= 140; offset += 20) {
    await editor.getByRole("button", { name: "Next original expenses", exact: true }).click()
    await expect(editor.getByText(`151 eligible originals · offset ${offset}. Saved links stay visible on every page.`, { exact: true })).toBeVisible()
    await expect(originalInput).toHaveValue("0.50")
    await expect(editor.getByText(`Transaction ${other.id}: draft CAD 0.25`, { exact: true })).toBeVisible()
  }
  await expect(editor.getByRole("button", { name: "Next original expenses", exact: true })).toBeDisabled()
  await editor.getByRole("button", { name: "Save allocations", exact: true }).click()
  await expect(editor).toContainText("Saved allocation set (revision 2)")
  expect((await dashboard(shell, "2026-01")).total_cents).toBe(15025)
  expect((await dashboard(shell, "2026-03")).total_cents).toBe(-25)
  await shell.page.reload()
  await expect(originalInput).toHaveValue("0.50")
  await expect(editor.getByLabel(`Allocate to transaction ${other.id} (CAD)`, { exact: true })).toHaveValue("0.25")
  await originalInput.fill("0.60")
  await editor.getByRole("button", { name: "Save allocations", exact: true }).click()
  await expect(editor).toContainText("Saved allocation set (revision 3)")
  const saved = await getJson<{ reimbursements: { allocations: { expense_transaction_id: number; amount_cents: number }[] }[] }>(
    shell, `/api/reimbursements?incoming_transaction_id=${incoming.id}`)
  expect(saved.reimbursements[0].allocations).toEqual([
    { expense_transaction_id: original.id, amount_cents: 60 },
    { expense_transaction_id: other.id, amount_cents: 25 },
  ])
  expect((await dashboard(shell, "2026-01")).total_cents).toBe(15015)
  expect((await dashboard(shell, "2026-03")).total_cents).toBe(-15)
  expect((await savedTransactions(shell)).map(({ id, date, description, amount_cents }) => ({ id, date, description, amount_cents }))).toEqual(immutable)
  expect(await Promise.all([original, other, incoming].map(row => getJson(shell, `/api/transactions/source?id=${row.id}`)))).toEqual(sources)
})
