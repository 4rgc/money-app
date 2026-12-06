import { test, expect } from "./fixtures"
import { deferred } from "./account-helpers"
import { seedPlanningRows } from "./planning-helpers"

test("Overview category-month and merchant evidence preserve independent report scope and exact accessible amounts", async ({ shell }) => {
  await seedPlanningRows(shell, [
    { date: "2026-10-01", description: "Fictional October cafe", amount: "-1.00", category: "Dining" },
    { date: "2026-11-01", description: "Fictional November cafe", amount: "-1.00", category: "Dining" },
    { date: "2026-11-02", description: "Fictional November refund", amount: "1.40", kind: "expense", category: "Dining" },
    { date: "2026-11-03", description: "Fictional trip cafe", amount: "-2.00", category: "Dining", irregular: true },
    { date: "2026-11-04", description: "Fictional groceries", amount: "-0.50", category: "Groceries" },
  ])
  await shell.page.goto(`${shell.productionUrl}/#overview`)
  await shell.page.getByLabel("Month", { exact: true }).fill("2026-11")
  await expect(shell.page.getByTestId("overview-total")).toHaveText("$0.10")
  await shell.page.getByRole("button", { name: "Prorated", exact: true }).click()
  await expect(shell.page.getByTestId("overview-loaded-scope")).toContainText("2026-11 · Regular only · Prorated")
  await shell.page.getByLabel("Trend category", { exact: true }).selectOption("Dining")
  await expect(shell.page.getByRole("heading", { name: "How has Dining spending changed by month?", exact: true })).toBeVisible()
  await shell.page.getByText("Monthly amounts and coverage", { exact: true }).click()
  const table = shell.page.getByRole("region", { name: "Monthly spending data", exact: true })
  await expect(table.getByRole("row")).toHaveCount(13)
  await expect(table.getByRole("row").filter({ hasText: "2026-01" })).toContainText("Unknown")
  await expect(table.getByRole("row").filter({ hasText: "2026-10" })).toContainText("$1.00")
  const november = table.getByRole("button", { name: "Inspect Dining, 2026-11, -$0.40", exact: true })
  await expect(november).toBeVisible()
  await november.press("Enter")
  const details = shell.page.getByRole("region", { name: /Dining.*contributions/ })
  await expect(details).toContainText("2026-11 · Regular only · prorated")
  await expect(details).toContainText("Signed report contributions total -$0.40")
  await expect(details.getByRole("link", { name: "Fictional November refund", exact: true })).toBeVisible()
  await expect(details).toContainText("-$0.40")
  await shell.page.getByRole("button", { name: "Close contributions", exact: true }).click()
  await expect(shell.page.getByLabel("Trend category", { exact: true })).toHaveValue("Dining")
  await shell.page.getByRole("button", { name: "All spending", exact: true }).click()
  await expect(shell.page.getByTestId("overview-total")).toHaveText("$2.10")
  await expect(shell.page.getByTestId("overview-loaded-scope")).toContainText("All spending (including irregular) · Prorated")
  const merchants = shell.page.getByRole("region", { name: "Merchant contributions", exact: true })
  await merchants.getByRole("button", { name: "Fictional trip cafe", exact: true }).click()
  await expect(shell.page.getByRole("region", { name: "Fictional trip cafe: contributions", exact: true }))
    .toContainText("2026-11 · All spending · prorated")
})

test("failed and late dashboard scope reads never relabel retained amounts and an empty chosen month remains selected", async ({ shell }) => {
  await seedPlanningRows(shell, [
    { date: "2026-10-01", description: "Fictional October", amount: "-1.01", category: "Dining" },
    { date: "2026-11-01", description: "Fictional November", amount: "-2.02", category: "Dining" },
  ])
  await shell.page.goto(`${shell.productionUrl}/#overview`)
  await shell.page.getByLabel("Month", { exact: true }).fill("2026-10")
  await expect(shell.page.getByTestId("overview-total")).toHaveText("$1.01")
  const reached = deferred(), release = deferred()
  let failDecember = true
  await shell.page.route("**/api/dashboard?**", async route => {
    const month = new URL(route.request().url()).searchParams.get("month")
    if (month === "2026-11") {
      const response = await route.fetch()
      reached.resolve()
      await release.promise
      await route.fulfill({ response })
    } else if (month === "2026-12" && failDecember) {
      await route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"fictional dashboard failure"}' })
    } else await route.continue()
  })
  await shell.page.getByLabel("Month", { exact: true }).fill("2026-11")
  await reached.promise
  await shell.page.getByLabel("Month", { exact: true }).fill("2026-12")
  await expect(shell.page.getByText("Could not refresh the report", { exact: true })).toBeVisible()
  release.resolve()
  await expect(shell.page.getByTestId("overview-total")).toHaveText("$1.01")
  await expect(shell.page.getByTestId("overview-loaded-scope")).toContainText("Last loaded: 2026-10")
  await expect(shell.page.getByTestId("overview-requested-scope")).toContainText("2026-12")
  failDecember = false
  await shell.page.getByRole("button", { name: "Retry current filters", exact: true }).click()
  await expect(shell.page.getByTestId("overview-loaded-scope")).toContainText("Loaded: 2026-12")
  await expect(shell.page.getByText("No imported observations in this selected month. The observed total is not proof of zero spending.", { exact: true })).toBeVisible()
  await expect(shell.page.getByLabel("Month", { exact: true })).toHaveValue("2026-12")
  await expect(shell.page.getByRole("button", { name: "View latest observed month: 2026-11", exact: true })).toBeVisible()
})
