import { test, expect } from "./fixtures"
import { allContributions, dashboard, getJson, savedTransactions, seedPlanningRows } from "./planning-helpers"
import { formatCadCents } from "../../src/lib/money/cad"

test("Budgets explicitly creates and completes an irregular plan without inventing categorized purchases", async ({ shell }) => {
  await seedPlanningRows(shell, [
    { date: "2026-12-03", description: "Fictional planned trip meal", amount: "-1.00", category: "Dining", irregular: true, group_name: "Fictional UI trip" },
  ])
  const before = await savedTransactions(shell)
  await shell.page.goto(`${shell.productionUrl}/#budgets`)
  const plans = shell.page.getByRole("region", { name: "Irregular group plans", exact: true })
  await plans.getByRole("button", { name: "Create irregular group plan", exact: true }).press("Enter")
  await plans.getByLabel("Exact group label", { exact: true }).fill("Fictional UI trip")
  await plans.getByLabel("Starting calendar year", { exact: true }).fill("2026")
  await plans.getByLabel("Total planned amount (CAD)", { exact: true }).fill("3.00")
  expect((await getJson<{ groups: unknown[] }>(shell, "/api/plans/groups")).groups).toEqual([])
  await plans.getByRole("button", { name: "Save group plan", exact: true }).press("Enter")
  await expect(plans.getByRole("status")).toContainText("Group plan saved.")
  let annualTotal = 0
  let plannedRemainder = 0
  for (let number = 1; number <= 12; number += 1) {
    const report = await dashboard(shell, `2026-${String(number).padStart(2, "0")}`, "prorated", true)
    annualTotal += report.total_cents
    plannedRemainder += (await allContributions(shell, report, { category: "Unallocated" })).total_cents ?? 0
  }
  expect(annualTotal).toBe(300)
  expect(plannedRemainder).toBe(200)
  await shell.page.goto(`${shell.productionUrl}/#overview`)
  await shell.page.getByLabel("Month", { exact: true }).fill("2026-01")
  await shell.page.getByRole("button", { name: "All spending", exact: true }).click()
  await shell.page.getByRole("button", { name: "Prorated", exact: true }).click()
  await expect(shell.page.getByTestId("overview-total")).toHaveText("$0.25")
  await shell.page.getByRole("button", { name: "Unallocated plan remainder", exact: true }).click()
  const contribution = shell.page.getByRole("region", { name: "Unallocated plan: contributions", exact: true })
  const january = await dashboard(shell, "2026-01", "prorated", true)
  const remainder = await allContributions(shell, january, { category: "Unallocated" })
  await expect(contribution).toContainText(formatCadCents(remainder.total_cents ?? 0))
  await expect(contribution).toContainText("unallocated plan")
  await expect(contribution.getByRole("link", { name: "Fictional UI trip", exact: true })).toHaveCount(0)
  await shell.page.goto(`${shell.productionUrl}/#budgets`)
  await plans.getByRole("checkbox", { name: "Mark complete on save (use net actual instead of the planned minimum)", exact: true }).check()
  await plans.getByRole("button", { name: "Save group plan", exact: true }).press("Enter")
  await expect(plans).toContainText("Saved revision 2")
  const completed = await dashboard(shell, "2026-01", "prorated", true)
  expect(completed.total_cents).toBe(9)
  expect((await allContributions(shell, completed, { category: "Unallocated" })).items).toEqual([])
  expect((await dashboard(shell, "2026-12", "actual", true)).total_cents).toBe(100)
  expect(await savedTransactions(shell)).toEqual(before)
})

test("Transactions explicitly links a partial refund and requires confirmed unlink while keeping original evidence unchanged", async ({ shell }) => {
  const [original, incoming] = await seedPlanningRows(shell, [
    { date: "2026-01-10", description: "Fictional UI original expense", amount: "-2.00", category: "Dining" },
    { date: "2026-02-10", description: "Fictional UI partial refund", amount: "1.50", kind: "expense", category: "Other" },
  ])
  const before = await savedTransactions(shell)
  const sourceBefore = await Promise.all(before.map(row => getJson(shell, `/api/transactions/source?id=${row.id}`)))
  await shell.page.goto(`${shell.productionUrl}/#transactions?transaction_id=${incoming.id}`)
  const allocations = shell.page.getByRole("region", { name: "Refund and reimbursement allocations", exact: true })
  const amount = allocations.getByLabel(`Allocate to transaction ${original.id} (CAD)`, { exact: true })
  await expect(amount).toBeVisible()
  await amount.fill("1.00")
  await allocations.getByLabel("Unallocated remainder classification", { exact: true }).selectOption("expense")
  expect((await dashboard(shell, "2026-01")).total_cents).toBe(200)
  await allocations.getByRole("button", { name: "Save allocations", exact: true }).press("Enter")
  await expect(allocations.getByRole("status")).toContainText("Allocations saved.")
  await expect(allocations).toContainText("Saved allocation set (revision 1)")
  expect((await dashboard(shell, "2026-01")).total_cents).toBe(100)
  expect((await dashboard(shell, "2026-02")).total_cents).toBe(-50)
  await expect(allocations.getByRole("link", { name: `Original transaction ${original.id}`, exact: true }))
    .toHaveAttribute("href", `#transactions?transaction_id=${original.id}`)
  await allocations.getByRole("button", { name: "Unlink all allocations", exact: true }).click()
  await expect(allocations.getByText("Remove every link for this receipt?", { exact: true })).toBeVisible()
  await allocations.getByRole("button", { name: "Keep links", exact: true }).press("Enter")
  expect((await dashboard(shell, "2026-01")).total_cents).toBe(100)
  await allocations.getByRole("button", { name: "Unlink all allocations", exact: true }).click()
  await allocations.getByRole("button", { name: "Confirm unlink all", exact: true }).press("Enter")
  await expect(allocations).toContainText("Saved allocation set (revision 2)")
  expect((await dashboard(shell, "2026-01")).total_cents).toBe(200)
  expect((await dashboard(shell, "2026-02")).total_cents).toBe(-150)
  const after = await savedTransactions(shell)
  expect(after.map(({ id, date, description, amount_cents, kind, category, irregular, group_name }) =>
    ({ id, date, description, amount_cents, kind, category, irregular, group_name })))
    .toEqual(before.map(({ id, date, description, amount_cents, kind, category, irregular, group_name }) =>
      ({ id, date, description, amount_cents, kind, category, irregular, group_name })))
  expect(await Promise.all(after.map(row => getJson(shell, `/api/transactions/source?id=${row.id}`)))).toEqual(sourceBefore)
})
