import { test, expect } from "./fixtures"

test("processed transaction counts are distinct from grouped review counts", async ({ shell }) => {
  const unique = Array.from({ length: 80 }, (_, index) => `Fictional grouped purchase ${index}`)
  await shell.seedReviewTransactions([...unique, ...unique.slice(0, 50)])
  await shell.page.goto(`${shell.productionUrl}/#review`)
  await shell.page.getByRole("button", { name: "Run local categorization" }).click()
  await expect(shell.page.getByRole("status").filter({ hasText: "Categorization complete." }))
    .toContainText("130 of 130 transactions processed", { timeout: 30_000 })
  await expect(shell.page.getByText("Review groups: 80 ready · 0 need a decision", { exact: true })).toBeVisible()
  await expect(shell.page.getByText(/Matching descriptions are grouped for review; one group can cover multiple transactions/)).toBeVisible()
  const response = await shell.api.get(`${shell.productionUrl}/api/categorization/groups?source=ledger&status=all&offset=0&limit=100`)
  const result = await response.json() as { total: number; groups: { occurrences: number }[] }
  expect(result.total).toBe(80)
  expect(result.groups.reduce((sum, group) => sum + group.occurrences, 0)).toBe(130)
})

test("persisted fictional ledger proposal is run explicitly and confirmed with current review choices", async ({ shell }) => {
  await shell.seedReviewTransactions(["Fictional coffee purchase"])
  await shell.page.goto(`${shell.productionUrl}/#categorization`)

  await expect(shell.page.getByText("Review queue", { exact: true })).toBeVisible()
  await expect(shell.page.getByRole("button", { name: "Run local categorization" })).toBeVisible()
  const pendingBefore = await shell.api.get(`${shell.productionUrl}/api/categorization/groups?source=ledger&status=pending&offset=0&limit=20`)
  expect((await pendingBefore.json()).total).toBe(0)

  await shell.page.getByRole("button", { name: "Run local categorization" }).click()
  await expect(shell.page.getByRole("heading", { name: "Fictional coffee purchase" })).toBeVisible({ timeout: 15_000 })
  await expect(shell.page.getByText("Proposed · Dining")).toBeVisible()
  await expect(shell.page.getByText(/1 occurrence · Location not supplied/).first()).toBeVisible()
  await expect(shell.page.getByRole("checkbox", { name: /^Reuse confirmed type and category for matching descriptions/ })).toBeChecked()

  const proposal = await shell.api.get(`${shell.productionUrl}/api/categorization/groups?source=ledger&status=pending&offset=0&limit=20`)
  expect((await proposal.json()).total).toBe(1)
  await shell.page.getByRole("checkbox", { name: "Select Fictional coffee purchase" }).check()
  const stillPending = await shell.api.get(`${shell.productionUrl}/api/categorization/groups?source=ledger&status=pending&offset=0&limit=20`)
  expect((await stillPending.json()).total).toBe(1)

  await shell.page.getByRole("button", { name: "Confirm 1 selected" }).click()
  await expect(shell.page.getByText(/1 directly confirmed; 0 matching groups automatically applied/)).toBeVisible()
  const after = await shell.api.get(`${shell.productionUrl}/api/categorization/groups?source=ledger&status=pending&offset=0&limit=20`)
  expect((await after.json()).total).toBe(0)
  const transactions = await shell.api.get(`${shell.productionUrl}/api/transactions`)
  const row = (await transactions.json()).find((item: { description: string }) => item.description === "Fictional coffee purchase")
  expect(row.kind).toBe("expense")
  expect(row.category).toBe("Dining")
  expect(row.amount_cents).toBe(-425)
})

test("review permits category-only sample context only when a prepared source is configured", async ({ shell }) => {
  await shell.page.goto(`${shell.productionUrl}/#review`)
  await shell.page.getByRole("combobox", { name: "Review source" }).click()
  const samples = shell.page.getByRole("option", { name: "No prepared samples configured" })
  await expect(samples).toBeAttached()
  await expect(samples).toBeDisabled()
  await expect(shell.page.getByRole("button", { name: "Run local categorization" })).toBeEnabled()
})

test.describe("prepared samples", () => {
test.use({ sampleDescriptions: ["Fictional Northstar Cafe", "Fictional Northstar Cafe #2"] })

test("prepared sample judgments are hash-bound, branch learning is explicit, and no ledger data is created", async ({ shell }) => {
  await shell.page.goto(`${shell.productionUrl}/#review`)
  await shell.page.getByRole("combobox", { name: "Review source" }).click()
  await shell.page.getByRole("option", { name: "Prepared samples" }).click()
  await shell.page.getByRole("button", { name: "Run local categorization" }).click()
  await expect(shell.page.getByRole("heading", { name: "Fictional Northstar Cafe" })).toBeVisible({ timeout: 15_000 })
  await expect(shell.page.getByRole("checkbox", { name: "Learn category judgments for this prepared sample hash" })).toBeChecked()
  await expect(shell.page.getByRole("checkbox", { name: /Also reuse for explicit whole-token merchant branches/ })).not.toBeChecked()
  await expect(shell.page.getByRole("combobox", { name: "Transaction type" })).toHaveCount(0)
  await shell.page.getByRole("checkbox", { name: /Also reuse for explicit whole-token merchant branches/ }).check()
  await shell.page.getByRole("button", { name: "Confirm this group" }).last().click()
  await expect(shell.page.getByText(/1 directly confirmed/)).toBeVisible()
  const samples = await shell.api.get(`${shell.productionUrl}/api/categorization/groups?source=samples&status=all&offset=0&limit=20`)
  expect((await samples.json()).groups[0].status).toBe("approved")
  const transactions = await shell.api.get(`${shell.productionUrl}/api/transactions`)
  expect(await transactions.json()).toEqual([])
  const rules = await shell.api.get(`${shell.productionUrl}/api/categorization/rules?source=samples`)
  expect((await rules.json()).rules).toHaveLength(1)
  expect((await rules.json()).rules[0].match_scope).toBe("branches")
})
})

test("an unresolved ledger type cannot be selected or confirmed", async ({ shell }) => {
  await shell.seedReviewTransactions(["Fictional coffee purchase"])
  await shell.page.goto(`${shell.productionUrl}/#review`)
  await shell.page.getByRole("button", { name: "Run local categorization" }).click()
  await expect(shell.page.getByRole("heading", { name: "Fictional coffee purchase" })).toBeVisible({ timeout: 15_000 })
  await shell.page.getByRole("combobox", { name: "Transaction type" }).click()
  await shell.page.getByRole("option", { name: "Unreviewed" }).click()
  await expect(shell.page.getByRole("button", { name: "Confirm this group" }).last()).toBeDisabled()
  await expect(shell.page.getByRole("checkbox", { name: "Select Fictional coffee purchase" })).toBeDisabled()
})

test("an offline model leaves existing proposals reviewable and manually confirmable", async ({ shell }) => {
  await shell.seedReviewTransactions(["Fictional offline-preexisting cafe"])
  await shell.page.goto(`${shell.productionUrl}/#review`)
  await shell.page.getByRole("button", { name: "Run local categorization" }).click()
  await expect(shell.page.getByRole("heading", { name: "Fictional offline-preexisting cafe" })).toBeVisible({ timeout: 15_000 })
  await shell.seedReviewTransactions(["Fictional offline-new market"])
  shell.setModelOffline(true)
  await shell.page.getByRole("button", { name: "Run local categorization" }).click()
  await expect(shell.page.getByText(/Categorization stopped:/)).toBeVisible({ timeout: 15_000 })
  await expect(shell.page.getByRole("heading", { name: "Fictional offline-preexisting cafe" })).toBeVisible()
  await shell.page.getByRole("button", { name: "Confirm this group" }).first().click()
  await expect(shell.page.getByText(/1 directly confirmed/)).toBeVisible()
})

test("ready selections survive pagination and bulk confirmation uses both persisted groups", async ({ shell }) => {
  const descriptions = Array.from({ length: 21 }, (_, index) => `Fictional market ${String(index + 1).padStart(2, "0")}`)
  await shell.seedReviewTransactions(descriptions)
  await shell.page.goto(`${shell.productionUrl}/#review`)
  await shell.page.getByRole("button", { name: "Run local categorization" }).click()
  await expect(shell.page.getByRole("button", { name: "Fictional market 01 1" })).toBeVisible({ timeout: 20_000 })
  await shell.page.getByRole("checkbox", { name: "Select Fictional market 01" }).check()
  await shell.page.getByRole("button", { name: "Next" }).click()
  await expect(shell.page.getByRole("button", { name: "Fictional market 21 1" })).toBeVisible()
  await shell.page.getByRole("checkbox", { name: "Select Fictional market 21" }).check()
  await expect(shell.page.getByText("2/100 selected across pages")).toBeVisible()
  await shell.page.getByRole("button", { name: "Confirm 2 selected" }).click()
  await expect(shell.page.getByText(/2 directly confirmed; 0 matching groups automatically applied/)).toBeVisible()
  await expect(shell.page.getByText("1–19 of 19", { exact: true })).toBeVisible()
  await expect(shell.page.getByRole("button", { name: "Previous", exact: true })).toBeDisabled()
  const pending = await shell.api.get(`${shell.productionUrl}/api/categorization/groups?source=ledger&status=pending&offset=0&limit=20`)
  expect((await pending.json()).total).toBe(19)
})

test("learning confirmation cascades to an eligible pending group beyond the loaded page", async ({ shell }) => {
  const descriptions = [
    "PRESTO PAYMENT",
    ...Array.from({ length: 100 }, (_, index) => `Fictional independent shop ${String(index + 1).padStart(3, "0")}`),
    "PRESTO PAYMENT #2",
  ]
  await shell.seedReviewTransactions(descriptions)
  await shell.page.goto(`${shell.productionUrl}/#categorization`)
  await shell.page.getByRole("button", { name: "Run local categorization" }).click()
  await expect(shell.page.getByText("Review groups: 102 ready · 0 need a decision", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(shell.page.getByRole("button", { name: "PRESTO PAYMENT 1" })).toBeVisible()
  await shell.page.getByRole("button", { name: "Confirm this group" }).first().click()
  await expect(shell.page.getByText(/1 directly confirmed; 1 matching groups automatically applied/)).toBeVisible()

  const remaining = await shell.api.get(`${shell.productionUrl}/api/categorization/groups?source=ledger&status=pending&offset=0&limit=100`)
  const pending = await remaining.json()
  expect(pending.total).toBe(100)
  expect(pending.groups.map((group: { description: string }) => group.description)).not.toContain("PRESTO PAYMENT #2")
  const rows = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()
  expect(rows.find((row: { description: string }) => row.description === "PRESTO PAYMENT #2").category).toBe("Groceries")
})

test("an unselected edited matching group is protected from cascade and its draft survives navigation", async ({ shell }) => {
  await shell.seedReviewTransactions(["PRESTO PAYMENT", "PRESTO PAYMENT #2"])
  await shell.page.goto(`${shell.productionUrl}/#categorization`)
  await shell.page.getByRole("button", { name: "Run local categorization" }).click()
  await expect(shell.page.getByRole("button", { name: "PRESTO PAYMENT #2 1" })).toBeVisible({ timeout: 20_000 })
  await shell.page.getByRole("button", { name: "PRESTO PAYMENT #2 1" }).click()
  await shell.page.getByRole("combobox", { name: "Category" }).click()
  await shell.page.getByRole("option", { name: "Health" }).click()
  await shell.page.getByRole("button", { name: "PRESTO PAYMENT 1" }).click()
  await shell.page.getByRole("button", { name: "Confirm this group" }).first().click()
  await expect(shell.page.getByText(/1 directly confirmed; 0 matching groups automatically applied/)).toBeVisible()

  const groups = await (await shell.api.get(`${shell.productionUrl}/api/categorization/groups?source=ledger&status=pending&offset=0&limit=20`)).json()
  expect(groups.total).toBe(1)
  expect(groups.groups[0].description).toBe("PRESTO PAYMENT #2")
  const rows = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()
  expect(rows.find((row: { description: string }) => row.description === "PRESTO PAYMENT #2").category).toBe("Uncategorized")

  await shell.page.goto(`${shell.productionUrl}/#transactions`)
  await shell.page.goto(`${shell.productionUrl}/#categorization`)
  await shell.page.getByRole("button", { name: "PRESTO PAYMENT #2 1" }).click()
  await expect(shell.page.getByRole("combobox", { name: "Category" })).toContainText("Health")
})

test("double activation during a delayed persisted approval sends one request", async ({ shell }) => {
  await shell.seedReviewTransactions(["Fictional coffee purchase"])
  await shell.page.goto(`${shell.productionUrl}/#review`)
  await shell.page.getByRole("button", { name: "Run local categorization" }).click()
  await expect(shell.page.getByRole("heading", { name: "Fictional coffee purchase" })).toBeVisible({ timeout: 15_000 })

  let approvals = 0
  await shell.page.route("**/api/categorization/approve", async (route) => {
    approvals += 1
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 300))
    await route.continue()
  })
  await shell.page.getByRole("button", { name: "Confirm this group" }).last().dblclick()
  await expect(shell.page.getByText(/1 directly confirmed/)).toBeVisible()
  expect(approvals).toBe(1)
  expect((await (await shell.api.get(`${shell.productionUrl}/api/categorization/groups?source=ledger&status=pending&offset=0&limit=20`)).json()).total).toBe(0)
})

test("Review remains usable without horizontal overflow at 320px in light and dark themes", async ({ shell }) => {
  await shell.seedReviewTransactions(["Fictional exceptionally long Japanese merchant description with mixed words and numbers 2026"])
  await shell.page.setViewportSize({ width: 320, height: 800 })
  await shell.page.goto(`${shell.productionUrl}/#review`)
  await shell.page.getByRole("button", { name: "Run local categorization" }).click()
  await expect(shell.page.getByRole("heading", { name: /Fictional exceptionally long Japanese merchant/ })).toBeVisible({ timeout: 15_000 })
  for (const colorScheme of ["light", "dark"] as const) {
    await shell.page.emulateMedia({ colorScheme })
    await expect(shell.page.getByRole("button", { name: "Confirm this group" }).last()).toBeVisible()
    const overflow = await shell.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(overflow, `horizontal overflow in ${colorScheme} mode`).toBe(false)
  }
})
