import type { Page } from "@playwright/test"
import { test, expect } from "./fixtures"
import { deferred } from "./account-helpers"
import { getJson, saveBudget, type BudgetSnapshot } from "./planning-helpers"

const target = (page: Page, category: string) => page.getByLabel(`${category} (CAD, optional)`, { exact: true })
const income = (page: Page) => page.getByLabel("Planned net income (CAD, optional)", { exact: true })
const save = (page: Page) => page.getByRole("button", { name: "Save budget", exact: true })

async function openBudget(page: Page, url: string, month = "2027-01") {
  await page.goto(`${url}/#budgets`)
  await page.getByLabel("Budget month", { exact: true }).fill(month)
  await expect(page.getByRole("heading", { name: `Saved plan: ${month}`, exact: true })).toBeVisible()
  await expect(save(page)).toBeEnabled()
}

test("Budgets saves only explicit future targets and keeps month and route drafts in session", async ({ shell }) => {
  await openBudget(shell.page, shell.productionUrl)
  await target(shell.page, "Dining").fill("0")
  await target(shell.page, "Groceries").fill("600.01")
  await income(shell.page).fill("6500")
  await save(shell.page).click()
  await expect(shell.page.getByRole("status").filter({ hasText: "Budget saved." })).toBeVisible()
  expect(await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")).toMatchObject({
    revision: 1, planned_income_cents: 650000, category_targets: { Dining: 0, Groceries: 60001 },
    planned_capacity_cents: 589999,
  })
  await target(shell.page, "Dining").fill("12.34")
  await shell.page.getByLabel("Budget month", { exact: true }).fill("2027-02")
  await expect(shell.page.getByRole("heading", { name: "Saved plan: 2027-02", exact: true })).toBeVisible()
  await target(shell.page, "Home").fill("222")
  await shell.page.getByRole("link", { name: "Overview", exact: true }).click()
  await shell.page.getByRole("link", { name: "Budgets", exact: true }).click()
  await expect(shell.page.getByLabel("Budget month", { exact: true })).toHaveValue("2027-02")
  await expect(target(shell.page, "Home")).toHaveValue("222")
  await shell.page.getByLabel("Budget month", { exact: true }).fill("2027-01")
  await expect(target(shell.page, "Dining")).toHaveValue("12.34")
  await expect(target(shell.page, "Transportation")).toHaveValue("")
  expect((await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")).category_targets.Dining).toBe(0)
  expect((await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-02")).revision).toBe(0)
})

test("copying previous month previews before adoption, never autosaves, and rejects changed source revisions", async ({ shell }) => {
  await saveBudget(shell, "2026-12", 0, { Dining: 12345 }, 400000)
  await openBudget(shell.page, shell.productionUrl)
  await target(shell.page, "Groceries").fill("99")
  await shell.page.getByRole("button", { name: "Preview previous month", exact: true }).click()
  await expect(shell.page.getByRole("heading", { name: "Copy preview: 2026-12", exact: true })).toBeVisible()
  await expect(target(shell.page, "Groceries")).toHaveValue("99")
  expect((await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")).revision).toBe(0)
  await shell.page.getByRole("button", { name: "Use in this draft", exact: true }).click()
  await expect(target(shell.page, "Dining")).toHaveValue("123.45")
  await expect(target(shell.page, "Groceries")).toHaveValue("")
  expect((await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")).revision).toBe(0)
  await saveBudget(shell, "2026-12", 1, { Dining: 23456 })
  await save(shell.page).click()
  await expect(shell.page.getByText("Your draft and saved revision differ", { exact: true })).toBeVisible()
  await expect(target(shell.page, "Dining")).toHaveValue("123.45")
  expect((await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")).revision).toBe(0)
})

test("competing tab budget save requires explicit load and rebase without discarding the draft", async ({ shell, context }) => {
  await openBudget(shell.page, shell.productionUrl)
  await target(shell.page, "Dining").fill("10")
  const other = await context.newPage()
  try {
    await openBudget(other, shell.productionUrl)
    await target(other, "Dining").fill("20")
    await save(other).click()
    await expect(other.getByRole("status").filter({ hasText: "Budget saved." })).toBeVisible()
    await save(shell.page).click()
    await expect(shell.page.getByText("Your draft and saved revision differ", { exact: true })).toBeVisible()
    await expect(target(shell.page, "Dining")).toHaveValue("10")
    expect((await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")).category_targets.Dining).toBe(2000)
    await shell.page.getByRole("button", { name: "Load current saved values", exact: true }).click()
    await expect(shell.page.getByRole("button", { name: "Keep draft on loaded revision", exact: true })).toBeEnabled()
    await expect(target(shell.page, "Dining")).toHaveValue("10")
    await shell.page.getByRole("button", { name: "Keep draft on loaded revision", exact: true }).click()
    await save(shell.page).click()
    await expect(shell.page.getByRole("status").filter({ hasText: "Budget saved." })).toBeVisible()
    expect(await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01"))
      .toMatchObject({ revision: 2, category_targets: { Dining: 1000 } })
  } finally { await other.close() }
})

test("lost budget reply locks the exact save across navigation and reconciliation preserves later drafts without replay", async ({ shell }) => {
  await openBudget(shell.page, shell.productionUrl)
  const reached = deferred(), release = deferred()
  let writes = 0
  let submitted: { operation_id: string } | undefined
  await shell.page.route("**/api/budgets", async route => {
    if (route.request().method() !== "POST") { await route.continue(); return }
    writes += 1
    submitted = route.request().postDataJSON() as { operation_id: string }
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    reached.resolve()
    await release.promise
    await route.abort("failed")
  })
  await target(shell.page, "Dining").fill("25")
  await save(shell.page).click()
  await reached.promise
  await expect(save(shell.page)).toBeDisabled()
  await target(shell.page, "Dining").fill("30")
  release.resolve()
  await expect(shell.page.getByText("Budget save needs verification", { exact: true })).toBeVisible()
  await shell.page.getByRole("link", { name: "Overview", exact: true }).click()
  await shell.page.getByRole("link", { name: "Budgets", exact: true }).click()
  await expect(target(shell.page, "Dining")).toHaveValue("30")
  await expect(save(shell.page)).toBeDisabled()
  await shell.page.route("**/api/planning/operations?**", route => route.fulfill({
    status: 503, contentType: "application/json", body: '{"error":"fictional receipt unavailable"}',
  }))
  await shell.page.getByRole("button", { name: "Check saved operation", exact: true }).click()
  await expect(shell.page.getByRole("status").filter({ hasText: "lock remains" })).toBeVisible()
  await expect(save(shell.page)).toBeDisabled()
  await shell.page.unroute("**/api/planning/operations?**")
  await shell.page.getByRole("button", { name: "Check saved operation", exact: true }).click()
  await expect(shell.page.getByRole("status").filter({ hasText: "Your later edits remain unsaved" })).toBeVisible()
  await expect(target(shell.page, "Dining")).toHaveValue("30")
  await expect(save(shell.page)).toBeEnabled()
  expect(writes).toBe(1)
  expect(submitted?.operation_id).toMatch(/^[a-f0-9]{32}$/)
  expect(await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01"))
    .toMatchObject({ revision: 1, category_targets: { Dining: 2500 } })
})

test("late budget acknowledgment updates only its submitted month while preserving newer month drafts", async ({ shell }) => {
  await openBudget(shell.page, shell.productionUrl)
  const reached = deferred(), release = deferred()
  await shell.page.route("**/api/budgets", async route => {
    if (route.request().method() !== "POST") { await route.continue(); return }
    const response = await route.fetch()
    reached.resolve()
    await release.promise
    await route.fulfill({ response })
  })
  await target(shell.page, "Dining").fill("25")
  await save(shell.page).click()
  await reached.promise
  await shell.page.getByLabel("Budget month", { exact: true }).fill("2027-02")
  await expect(shell.page.getByRole("heading", { name: "Saved plan: 2027-02", exact: true })).toBeVisible()
  await target(shell.page, "Dining").fill("41")
  release.resolve()
  await expect.poll(async () => (await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")).revision).toBe(1)
  await expect(target(shell.page, "Dining")).toHaveValue("41")
  await shell.page.getByLabel("Budget month", { exact: true }).fill("2027-01")
  await expect(target(shell.page, "Dining")).toHaveValue("25.00")
  await expect(save(shell.page)).toBeEnabled()
  expect((await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-02")).revision).toBe(0)
})
