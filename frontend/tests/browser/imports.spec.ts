import { expect, test } from "./fixtures"
import type { Page } from "@playwright/test"
import { selectOrCreateAccount } from "./account-helpers"

const source = "Date,Description,Amount\n2026-01-01,Fictional fare,-3.25\n2026-01-01,Fictional fare,-3.25\n2026-01-02,Fictional shop,-8.00"
async function setup(page: Page, url: string, csv = source, account = "Fictional import account") {
  await page.goto(`${url}/#imports`)
  await expect(page.getByRole("heading", { name: /^(File and account|Mapping|Preview|Final check)$/ })).toBeVisible()
  await expect(page.getByRole("button", { name: "Importing…", exact: true })).toHaveCount(0)
  for (let step = 0; step < 3 && !await page.getByLabel("Statement file").isVisible(); step++) {
    await page.getByRole("button", { name: "Back", exact: true }).click()
  }
  await selectOrCreateAccount(page, account)
  await page.getByLabel("Statement file").setInputFiles({ name: "fictional.csv", mimeType: "text/csv", buffer: Buffer.from(csv) })
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Mapping", exact: true })).toBeVisible()
}
async function preview(page: Page) {
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Preview", exact: true })).toBeVisible()
}
async function finish(page: Page) {
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Final check", exact: true })).toBeVisible()
  await expect(page.getByText(/There is no import undo/)).toBeVisible()
  await page.getByRole("button", { name: "Import selected rows", exact: true }).click()
}
test("guided selected import persists distinct identical purchases and blocks exact replay", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  await setup(page, productionUrl); await preview(page)
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(3)
  await page.getByLabel("Select source row 4").uncheck()
  await page.getByRole("button", { name: "Back", exact: true }).click()
  await preview(page)
  await expect(page.getByLabel("Select source row 4")).not.toBeChecked()
  await finish(page)
  await expect(page.getByRole("status").filter({ hasText: "2 transactions imported" })).toBeVisible()
  const rows = await (await api.get(`${productionUrl}/api/transactions`)).json() as { source_row: number }[]
  expect(rows.map(row => row.source_row).sort((a, b) => a - b)).toEqual([2, 3])
  await page.reload()
  await setup(page, productionUrl); await preview(page)
  await expect(page.getByText(/This file was already imported for this account/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeDisabled()
})
test("completed import opens fresh file setup and can import another file without replay", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  let commits = 0
  page.on("request", request => { if (request.method() === "POST" && request.url().endsWith("/api/commit")) commits++ })
  await setup(page, productionUrl); await preview(page); await finish(page)
  await expect(page.getByRole("status").filter({ hasText: "3 transactions imported" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "File and account", exact: true })).toBeFocused()
  await expect(page.getByLabel("Statement file")).toBeVisible()
  await expect(page.getByLabel("Statement file")).toHaveValue("")
  await expect(page.getByLabel("Account", { exact: true }).locator("option:checked")).toHaveText("Fictional import account")
  await expect(page.getByRole("button", { name: "Back", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Import selected rows", exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "File and account", exact: true })).toBeVisible()
  expect(commits).toBe(1)
  await setup(page, productionUrl, "Date,Description,Amount\n2026-02-01,Fictional next purchase,-1.25")
  await preview(page); await finish(page)
  await expect(page.getByRole("status").filter({ hasText: "1 transactions imported" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "File and account", exact: true })).toBeVisible()
  expect(commits).toBe(2)
  expect((await (await api.get(`${productionUrl}/api/transactions`)).json() as unknown[])).toHaveLength(4)
})
test("overlap candidates start unchecked while a distinct export offers new rows", async ({ shell }) => {
  const { page, productionUrl } = shell
  await setup(page, productionUrl); await preview(page); await finish(page)
  await setup(page, productionUrl, `${source}\n2026-01-03,Fictional new purchase,-2.00`)
  await preview(page)
  await expect(page.getByLabel("Select source row 2")).not.toBeChecked()
  await expect(page.getByLabel("Select source row 3")).not.toBeChecked()
  await expect(page.getByLabel("Select source row 5")).toBeChecked()
  await finish(page)
  await expect(page.getByRole("status").filter({ hasText: "1 transactions imported" })).toBeVisible()
})
test("the same statement can be explicitly imported into a different account", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  await setup(page, productionUrl, source, "Fictional first account")
  await preview(page); await finish(page)
  await expect(page.getByRole("status").filter({ hasText: "3 transactions imported" })).toBeVisible()
  await setup(page, productionUrl, source, "Fictional second account")
  await preview(page)
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(3)
  await finish(page)
  await expect(page.getByRole("status").filter({ hasText: "into Fictional second account" })).toBeVisible()
  const rows = await (await api.get(`${productionUrl}/api/transactions`)).json() as { account: string }[]
  expect(rows.filter(row => row.account === "Fictional first account")).toHaveLength(3)
  expect(rows.filter(row => row.account === "Fictional second account")).toHaveLength(3)
})
test("invalid UTF8 and row errors preserve mappings and permit corrected upload", async ({ shell }) => {
  const { page, productionUrl } = shell
  await setup(page, productionUrl, "When,Payee,Value\nbad-date,Fictional shop,-2.00")
  await page.getByLabel("Date column", { exact: true }).fill("When")
  await page.getByLabel("Description column").fill("Payee")
  await page.getByLabel("Amount column").fill("Value")
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("alert")).toContainText("Row 2: invalid date or amount.")
  await expect(page.getByLabel("Description column")).toHaveValue("Payee")
  await page.getByRole("button", { name: "Back", exact: true }).click()
  await page.getByLabel("Statement file").setInputFiles({ name: "bad.csv", mimeType: "text/csv", buffer: Buffer.from([0xff]) })
  await expect(page.getByRole("alert")).toContainText("UTF-8")
  await page.getByLabel("Statement file").setInputFiles({ name: "corrected.tsv", mimeType: "text/tab-separated-values",
    buffer: Buffer.from("\ufeffWhen\tPayee\tValue\n10/11/2026\t\"Fictional\nmultiline\"\t2.50") })
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await page.getByLabel("Date format", { exact: true }).selectOption("%d/%m/%Y")
  await page.getByLabel("Expense amounts in source").selectOption("true")
  await preview(page)
  await expect(page.getByText("2026-11-10", { exact: false })).toBeVisible()
  await expect(page.getByText("-$2.50 CAD", { exact: true })).toBeVisible()
})
test("late preview after account change cannot restore commit", async ({ shell }) => {
  const { page, productionUrl } = shell
  await setup(page, productionUrl)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let arrived!: () => void
  const intercepted = new Promise<void>(resolve => { arrived = resolve })
  let fulfilled!: () => void
  const completed = new Promise<void>(resolve => { fulfilled = resolve })
  await page.route("**/api/preview", async route => {
    const response = await route.fetch()
    arrived(); await gate
    await route.fulfill({ response })
    fulfilled()
  })
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await intercepted
  await page.getByRole("button", { name: "Back", exact: true }).click()
  await selectOrCreateAccount(page, "Fictional changed account")
  release()
  await completed
  await page.unroute("**/api/preview")
  await expect(page.getByRole("heading", { name: "File and account", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Import selected rows", exact: true })).toHaveCount(0)
})
test("uncertain committed result survives route navigation and verifies without a second commit", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  await setup(page, productionUrl); await preview(page)
  let commits = 0
  await page.route("**/api/commit", async route => {
    commits++
    await route.fetch()
    await route.abort("failed")
  })
  await finish(page)
  await expect(page.getByText(/Import outcome uncertain/)).toBeVisible()
  await page.getByRole("link", { name: "Transactions", exact: true }).click()
  await page.getByRole("link", { name: "Imports", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Submitted import — verification required" })).toBeVisible()
  await page.getByRole("button", { name: "Check saved ledger", exact: true }).click()
  await expect(page.getByRole("status").filter({ hasText: "never commit it again" })).toBeVisible()
  expect(commits).toBe(1)
  expect((await (await api.get(`${productionUrl}/api/transactions`)).json() as unknown[]).length).toBe(3)
})
test("320px guided import wraps full evidence in both OS themes", async ({ shell }) => {
  const { page, productionUrl } = shell
  await page.setViewportSize({ width: 320, height: 800 })
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme })
    await setup(page, productionUrl, `Date,Description,Amount\n2026-01-01,${"Fictional長い説明".repeat(20)},-3.25`)
    await preview(page)
    await expect(page.getByText("Fictional長い説明".repeat(20), { exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.getByLabel("Select source row 2").focus()
    await page.keyboard.press("Space")
    await expect(page.getByLabel("Select source row 2")).not.toBeChecked()
  }
})
test("competing account import invalidates old duplicate decisions", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  await setup(page, productionUrl); await preview(page)
  const response = await api.post(`${productionUrl}/api/preview`, {
    headers: { Origin: productionUrl }, data: { source: source + "\n", account: "Fictional import account", mapping: {} },
  })
  const current = await response.json() as { token: string }
  const committed = await api.post(`${productionUrl}/api/commit`, {
    headers: { Origin: productionUrl }, data: { token: current.token, selected: [0] },
  })
  expect(committed.ok()).toBe(true)
  await finish(page)
  await expect(page.getByRole("alert")).toContainText("This account changed since preview.")
  await expect(page.getByRole("heading", { name: "Mapping", exact: true })).toBeVisible()
  await preview(page)
  await expect(page.getByLabel("Select source row 2")).not.toBeChecked()
  await expect(page.getByLabel("Select source row 3")).not.toBeChecked()
})
test("uncertain unsubmitted result requires a new preview and fresh explicit selections", async ({ shell }) => {
  const { page, productionUrl } = shell
  await setup(page, productionUrl); await preview(page)
  let commits = 0
  await page.route("**/api/commit", async route => { commits++; await route.abort("failed") })
  await finish(page)
  await expect(page.getByText(/Import outcome uncertain/)).toBeVisible()
  await page.getByRole("button", { name: "Check saved ledger", exact: true }).click()
  await expect(page.getByRole("status").filter({ hasText: "NEW preview" })).toBeVisible()
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0)
  expect(commits).toBe(1)
  await page.unroute("**/api/commit")
  await page.getByLabel("Select source row 2").check()
  await finish(page)
  await expect(page.getByRole("status").filter({ hasText: "1 transactions imported" })).toBeVisible()
})
test("double activation submits only one atomic commit", async ({ shell }) => {
  const { page, productionUrl } = shell
  await setup(page, productionUrl); await preview(page)
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  let commits = 0
  await page.route("**/api/commit", async route => { commits++; await route.continue() })
  await page.getByRole("button", { name: "Import selected rows", exact: true }).evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
  await expect(page.getByRole("status").filter({ hasText: "3 transactions imported" })).toBeVisible()
  expect(commits).toBe(1)
})
