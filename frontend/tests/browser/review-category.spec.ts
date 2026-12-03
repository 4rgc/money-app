import type { APIRequestContext, Page } from "@playwright/test"
import { test, expect } from "./fixtures"

type Workspace = { page: Page; api: APIRequestContext; productionUrl: string }
type Row = {
  id: number; date: string; description: string; amount_cents: number; account: string
  import_id: number; source_row: number; kind: string; category: string
  irregular: boolean; group_name: string
}
const endpoint = "/api/categorization/transaction-category"
const purchases = (page: Page) => page.getByRole("region", { name: "Transactions in this group", exact: true })
const category = (page: Page, id: number) => page.getByRole("combobox", { name: `Category for transaction ${id}`, exact: true })
const purchase = (page: Page, id: number) => purchases(page).getByRole("listitem").filter({ has: category(page, id) })
const saveStatus = (page: Page) => page.getByRole("region", { name: "Individual category save", exact: true })
const confirm = (page: Page) => page.getByRole("button", { name: "Confirm this group", exact: true })
const runButton = (page: Page) => page.getByRole("button", { name: "Run local categorization", exact: true })
const groupButton = (page: Page, description: string) => page.locator('[aria-label="Review groups"]').getByRole("button").filter({ has: page.getByText(description, { exact: true }) })
const immutable = (row: Row) => ({
  id: row.id, date: row.date, description: row.description, amount_cents: row.amount_cents,
  account: row.account, import_id: row.import_id, source_row: row.source_row,
})

function gate() {
  let release!: () => void
  const promise = new Promise<void>(resolve => { release = resolve })
  return { promise, release }
}

async function rows(shell: Workspace): Promise<Row[]> {
  const response = await shell.api.get(`${shell.productionUrl}/api/transactions`)
  expect(response.ok()).toBe(true)
  return (await response.json() as Row[]).sort((a, b) => a.id - b.id)
}

async function groups(shell: Workspace) {
  const response = await shell.api.get(`${shell.productionUrl}/api/categorization/groups?source=ledger&status=pending&offset=0&limit=100`)
  expect(response.ok()).toBe(true)
  return await response.json() as { total: number; groups: { id: string; revision: number; description: string; occurrences: number }[] }
}

async function run(shell: Workspace, count: number) {
  await shell.page.goto(`${shell.productionUrl}/#review`)
  await runButton(shell.page).click()
  await expect(shell.page.getByRole("status").filter({ hasText: "Categorization complete." })).toBeVisible({ timeout: 20_000 })
  await open(shell.page, count)
}

async function open(page: Page, count: number) {
  const summary = page.getByText(`View ${count} ${count === 1 ? "transaction" : "transactions"}`, { exact: true })
  if (!await purchases(page).isVisible()) await summary.click()
  await expect(purchases(page).getByRole("listitem")).toHaveCount(Math.min(count, 20))
}

async function rules(shell: Workspace) {
  return await (await shell.api.get(`${shell.productionUrl}/api/categorization/rules?source=ledger`)).json()
}

test("two individual corrections persist in a mixed group, learn nothing, and survive confirming its last purchase", async ({ shell }) => {
  const { page } = shell
  await shell.seedReviewTransactions(Array(3).fill("Fictional mixed department store"))
  await run(shell, 3)
  const before = await rows(shell)
  const original = (await groups(shell)).groups[0]
  await expect(page.getByRole("checkbox", { name: /^Reuse confirmed type and category for matching descriptions/ })).toBeChecked()
  const requests: Record<string, unknown>[] = []
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === endpoint) requests.push(request.postDataJSON())
  })
  for (const [index, choice] of ["Shopping", "Dining"].entries()) {
    const row = before[index]
    await category(page, row.id).selectOption(choice)
    await purchase(page, row.id).getByRole("button", { name: "Save category", exact: true }).click()
    await expect(page.getByText(`View ${2 - index} ${index ? "transaction" : "transactions"}`, { exact: true })).toBeVisible()
    await expect(purchases(page).getByRole("listitem")).toHaveCount(2 - index)
    await expect(category(page, row.id)).toHaveCount(0)
    await expect(runButton(page)).toBeEnabled()
    expect(await rules(shell)).toEqual({ rules: [] })
    expect((await groups(shell)).groups[0].revision).toBe(original.revision + index + 1)
  }
  expect(requests).toHaveLength(2)
  for (const [index, request] of requests.entries()) {
    expect(Object.keys(request).sort()).toEqual(["category", "group_id", "operation_id", "review_version", "revision", "transaction_id"])
    expect(request).toMatchObject({ group_id: original.id, transaction_id: before[index].id, revision: original.revision + index })
    expect(request.operation_id).toMatch(/^[a-f0-9]{32}$/)
  }
  await confirm(page).last().click()
  await expect(page.getByText(/1 directly confirmed/)).toBeVisible()
  const after = await rows(shell)
  expect(after.map(row => row.category)).toEqual(["Shopping", "Dining", "Other"])
  expect(after.map(immutable)).toEqual(before.map(immutable))
  expect((await groups(shell)).total).toBe(0)
  await page.reload()
  expect((await rows(shell)).map(row => row.category)).toEqual(["Shopping", "Dining", "Other"])
})

test("individual drafts survive 23-row pagination and route changes, and can be explicitly discarded", async ({ shell }) => {
  const { page } = shell
  await shell.seedReviewTransactions(Array(23).fill("Fictional repeated individual purchase"))
  await run(shell, 23)
  const before = await rows(shell)
  const newest = before.at(-1)!
  await category(page, newest.id).selectOption("Shopping")
  await purchases(page).getByRole("button", { name: "Next transactions", exact: true }).click()
  await expect(purchases(page).getByRole("listitem")).toHaveCount(3)
  await category(page, before[0].id).selectOption("Health")
  await purchases(page).getByRole("button", { name: "Previous transactions", exact: true }).click()
  await expect(category(page, newest.id)).toHaveValue("Shopping")
  await page.goto(`${shell.productionUrl}/#transactions`)
  await page.goto(`${shell.productionUrl}/#review`)
  await open(page, 23)
  await expect(category(page, newest.id)).toHaveValue("Shopping")
  await confirm(page).last().click()
  await expect(page.getByText("Save or discard the individual category choices before confirming their group.", { exact: true })).toBeVisible()
  expect(await rows(shell)).toEqual(before)
  await purchase(page, newest.id).getByRole("button", { name: "Discard category choice", exact: true }).click()
  await purchases(page).getByRole("button", { name: "Next transactions", exact: true }).click()
  await expect(category(page, before[0].id)).toHaveValue("Health")
  await purchase(page, before[0].id).getByRole("button", { name: "Discard category choice", exact: true }).click()
  await expect(confirm(page).last()).toBeEnabled()
  expect(await rows(shell)).toEqual(before)
})

test("a delayed double activation sends one save and retains the shared lock across navigation and group changes", async ({ shell }) => {
  const { page } = shell
  await shell.seedReviewTransactions(["Fictional alpha shop", "Fictional alpha shop", "Fictional beta shop"])
  await run(shell, 2)
  const row = (await rows(shell))[0]
  const reached = gate(), hold = gate()
  let posts = 0
  await page.route(`**${endpoint}`, async route => {
    posts++
    reached.release()
    await hold.promise
    await route.fulfill({ response: await route.fetch() })
  })
  await category(page, row.id).selectOption("Shopping")
  await purchase(page, row.id).getByRole("button", { name: "Save category", exact: true }).dblclick()
  await reached.promise
  try {
    for (const button of await confirm(page).all()) await expect(button).toBeDisabled()
    await expect(runButton(page)).toBeDisabled()
    await page.goto(`${shell.productionUrl}/#transactions`)
    await page.goto(`${shell.productionUrl}/#review`)
    await expect(saveStatus(page)).toContainText("Saving this transaction")
    await expect(runButton(page)).toBeDisabled()
    await page.locator('[aria-label="Review groups"]').getByRole("button").filter({ hasText: "Fictional beta shop" }).first().click()
    for (const button of await confirm(page).all()) await expect(button).toBeDisabled()
    expect(posts).toBe(1)
  } finally { hold.release() }
  await expect.poll(async () => (await rows(shell))[0].category).toBe("Shopping")
  await expect(runButton(page)).toBeEnabled()
  expect(posts).toBe(1)
})

test("lost save reply is never replayed, and only its exact saved marker permits reconciliation", async ({ shell }) => {
  const { page } = shell
  await shell.seedReviewTransactions(Array(2).fill("Fictional lost category reply"))
  await run(shell, 2)
  const row = (await rows(shell))[0]
  let posts = 0, reads = 0, mismatch = true
  await page.route(`**${endpoint}`, async route => {
    posts++
    await route.fetch()
    await route.abort("failed")
  })
  await page.route(`**${endpoint}?**`, async route => {
    reads++
    const response = await route.fetch()
    const body = await response.json()
    await route.fulfill({ response, json: mismatch ? { ...body, operation_id: "0".repeat(32) } : body })
  })
  await category(page, row.id).selectOption("Shopping")
  await purchase(page, row.id).getByRole("button", { name: "Save category", exact: true }).click()
  await expect(saveStatus(page)).toContainText("outcome is unknown")
  expect(posts).toBe(1)
  expect(reads).toBe(0)
  await page.goto(`${shell.productionUrl}/#transactions`)
  await page.goto(`${shell.productionUrl}/#review`)
  await expect(confirm(page).last()).toBeDisabled()
  await saveStatus(page).getByRole("button", { name: "Load saved category state", exact: true }).click()
  await expect(saveStatus(page)).toContainText("does not prove this save succeeded")
  await expect(runButton(page)).toBeDisabled()
  mismatch = false
  await saveStatus(page).getByRole("button", { name: "Load saved category state", exact: true }).click()
  await expect(page.getByText("View 1 transaction", { exact: true })).toBeVisible()
  await expect(runButton(page)).toBeEnabled()
  expect(reads).toBe(2)
  expect(posts).toBe(1)
  expect((await rows(shell)).map(row => row.category)).toEqual(["Shopping", "Uncategorized"])
  expect(await rules(shell)).toEqual({ rules: [] })
})

test("a cross-tab CAS manual edit returns 409 and retains the correction for explicit comparison", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  await shell.seedReviewTransactions(Array(2).fill("Fictional cross-tab category"))
  await run(shell, 2)
  const row = (await rows(shell))[0]
  await category(page, row.id).selectOption("Shopping")
  const expected = { kind: row.kind, category: row.category, irregular: !!row.irregular, group_name: row.group_name }
  const update = await api.post(`${productionUrl}/api/update`, {
    headers: { Origin: productionUrl }, data: { id: row.id, expected, changes: { ...expected, category: "Health" } },
  })
  expect(update.ok(), await update.text()).toBe(true)
  const response = page.waitForResponse(response => new URL(response.url()).pathname === endpoint && response.request().method() === "POST")
  await purchase(page, row.id).getByRole("button", { name: "Save category", exact: true }).click()
  expect((await response).status()).toBe(409)
  await expect(saveStatus(page)).toContainText("Your category choice is retained")
  await expect(category(page, row.id)).toHaveValue("Shopping")
  await expect(saveStatus(page).getByRole("button", { name: "Discard conflicting correction", exact: true })).toHaveCount(0)
  await saveStatus(page).getByRole("button", { name: "Load saved category state", exact: true }).click()
  await expect(saveStatus(page)).toContainText("Saved category: Health")
  await expect(saveStatus(page)).toContainText("Your choice: Shopping")
   await expect(saveStatus(page).getByRole("link", { name: "Edit in Transactions", exact: true })).toHaveAttribute("href", "#transactions")
   await saveStatus(page).getByRole("link", { name: "Edit in Transactions", exact: true }).click()
   await expect(page.getByRole("heading", { name: "Transactions", level: 1, exact: true })).toBeVisible()
   await page.goto(`${productionUrl}/#review`)
   await expect(saveStatus(page)).toContainText("Your choice: Shopping")
  await expect(confirm(page).last()).toBeDisabled()
   await saveStatus(page).getByRole("button", { name: "Discard conflicting correction", exact: true }).click()
   await expect(runButton(page)).toBeEnabled()
   await expect(saveStatus(page)).toContainText("the saved category was not changed")
  expect((await rows(shell))[0].category).toBe("Health")
  expect(await rules(shell)).toEqual({ rules: [] })
})

test("individual drafts protect matching groups from learned cascades", async ({ shell }) => {
  const { page } = shell
  await shell.seedReviewTransactions(["PRESTO PAYMENT", "PRESTO PAYMENT #2"])
  await run(shell, 1)
  await groupButton(page, "PRESTO PAYMENT #2").click()
  await open(page, 1)
  const branch = (await rows(shell))[1]
  await category(page, branch.id).selectOption("Shopping")
  await confirm(page).last().click()
  await expect(page.getByText("Save or discard the individual category choices before confirming their group.", { exact: true })).toBeVisible()
  await groupButton(page, "PRESTO PAYMENT").click()
  await page.getByRole("checkbox", { name: /Also reuse for explicit whole-token merchant branches/ }).check()
  await confirm(page).last().click()
  await expect(page.getByText(/1 directly confirmed; 0 matching groups automatically applied/)).toBeVisible()
  expect((await groups(shell)).groups.map(group => group.description)).toEqual(["PRESTO PAYMENT #2"])
  expect((await rows(shell))[1].category).toBe("Uncategorized")
  await groupButton(page, "PRESTO PAYMENT #2").click()
  await open(page, 1)
  await expect(category(page, branch.id)).toHaveValue("Shopping")
})

test("group approval holds the shared purchase gate until its delayed response finishes", async ({ shell }) => {
  const { page } = shell
  await shell.seedReviewTransactions(["Fictional alpha approval", "Fictional beta correction"])
  await run(shell, 1)
  const reached = gate(), hold = gate()
  await page.route("**/api/categorization/approve", async route => {
    reached.release()
    await hold.promise
    await route.fulfill({ response: await route.fetch() })
  })
  await confirm(page).last().click()
  await reached.promise
  try {
    await groupButton(page, "Fictional beta correction").click()
    await open(page, 1)
    await expect(category(page, (await rows(shell))[1].id)).toBeDisabled()
    await expect(purchases(page).getByRole("button", { name: "Save category", exact: true })).toBeDisabled()
    await expect(runButton(page)).toBeDisabled()
  } finally { hold.release() }
  await expect(runButton(page)).toBeEnabled()
})

test.describe("individual category source isolation", () => {
  test.use({ sampleDescriptions: ["Fictional prepared category sample"] })

  test("late ledger reads cannot leak controls into samples and individual drafts survive switching back", async ({ shell }) => {
    const { page } = shell
    await shell.seedReviewTransactions(Array(2).fill("Fictional ledger category source"))
    await run(shell, 2)
    const row = (await rows(shell))[0]
    await category(page, row.id).selectOption("Shopping")
    await page.getByText("View 2 transactions", { exact: true }).click()
    const reached = gate(), hold = gate(), finished = gate()
    await page.route("**/api/categorization/transactions?**", async route => {
      const response = await route.fetch()
      reached.release()
      await hold.promise
      await route.fulfill({ response })
      finished.release()
    })
    await page.getByText("View 2 transactions", { exact: true }).click()
    await reached.promise
    try {
      await page.getByRole("combobox", { name: "Review source", exact: true }).click()
      await page.getByRole("option", { name: "Prepared samples", exact: true }).click()
      await runButton(page).click()
      await expect(page.getByRole("heading", { name: "Fictional prepared category sample", exact: true })).toBeVisible({ timeout: 20_000 })
    } finally { hold.release() }
    await finished.promise
    await expect(purchases(page)).toHaveCount(0)
    await expect(page.getByRole("combobox", { name: /^Category for transaction/ })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Save category", exact: true })).toHaveCount(0)
    await page.unroute("**/api/categorization/transactions?**")
    await page.getByRole("combobox", { name: "Review source", exact: true }).click()
    await page.getByRole("option", { name: "Imported transactions", exact: true }).click()
    await open(page, 2)
    await expect(category(page, row.id)).toHaveValue("Shopping")
    expect((await rows(shell)).map(row => row.category)).toEqual(["Uncategorized", "Uncategorized"])
  })
})

test("native category selection and save work by keyboard at 320px in both themes with 44px targets", async ({ shell }) => {
  const { page } = shell
  await shell.seedReviewTransactions(["Fictional long individual purchase description for a narrow mobile review viewport"])
  await page.setViewportSize({ width: 320, height: 900 })
  await run(shell, 1)
  const row = (await rows(shell))[0]
  const select = category(page, row.id)
  expect(await select.evaluate(element => element.tagName)).toBe("SELECT")
  await expect(purchase(page, row.id).getByText("Category for this transaction", { exact: true })).toBeVisible()
  await select.focus()
  await select.press("Home")
  await select.press("ArrowDown")
  await select.press("Enter")
  await select.press("Escape")
  await expect(purchase(page, row.id).getByRole("button", { name: "Save category", exact: true })).toBeEnabled()
  const chosen = await select.inputValue()
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), colorScheme).toBe(true)
    for (const control of [select, purchase(page, row.id).getByRole("button", { name: "Save category", exact: true }), purchase(page, row.id).getByRole("button", { name: "Discard category choice", exact: true })]) {
      const box = await control.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.height).toBeGreaterThanOrEqual(44)
      expect(box!.width).toBeGreaterThanOrEqual(44)
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(320)
    }
  }
  await select.focus()
  await page.keyboard.press("Tab")
  await expect(purchase(page, row.id).getByRole("button", { name: "Save category", exact: true })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(saveStatus(page)).toContainText("No rule was learned")
  expect((await rows(shell))[0].category).toBe(chosen)
  expect((await groups(shell)).total).toBe(0)
  expect(await rules(shell)).toEqual({ rules: [] })
})
