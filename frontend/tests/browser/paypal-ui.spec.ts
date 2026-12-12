import { createHash, randomBytes } from "node:crypto"
import type { Page, TestInfo } from "@playwright/test"
import { expect, test } from "./fixtures"
import { savedAccounts, seedAccount } from "./account-helpers"
import { paypalCsv, type PayPalCsvRow } from "./paypal-fixtures"

function cadPurchase(name: string, amount: string, transactionId: string, date = "08/12/2026"): PayPalCsvRow[] {
  return [
    {
      Date: date, Time: "10:30:00", TimeZone: "UTC", Name: name,
      Type: "PreApproved Payment Bill User Payment", Status: "Completed", Currency: "CAD",
      Amount: `-${amount}`, Fees: "0.00", Total: `-${amount}`,
      Balance: (100 - Number(amount)).toFixed(2),
      "Transaction ID": transactionId, "Item Title": "Fictional paper goods",
    },
    {
      Date: date, Time: "10:30:00", TimeZone: "UTC", Name: name,
      Type: "Bank Deposit to PP Account ", Status: "Pending", Currency: "CAD",
      Amount: amount, Fees: "0.00", Total: amount,
      Balance: "100.00", "Transaction ID": `${transactionId}-funding`, "Item Title": "Fictional paper goods",
    },
  ]
}

function fileBuffer(rows: readonly PayPalCsvRow[]) {
  return Buffer.from(paypalCsv(rows))
}

async function openPayPalSetup(
  page: Page,
  url: string,
  accountName: string,
  rows: readonly PayPalCsvRow[],
  filename = "fictional-paypal.csv",
  createIfMissing = true,
) {
  await page.goto(`${url}/#imports`)
  await expect(page.getByRole("heading", { name: "File and account", exact: true })).toBeVisible()
  const format = page.getByLabel("Import format", { exact: true })
  await format.selectOption("paypal")
  const accountSelect = page.getByLabel("Account", { exact: true })
  await expect(accountSelect).toBeEnabled()
  const existing = accountSelect.getByRole("option", { name: accountName, exact: true })
  if (await existing.count()) {
    await accountSelect.selectOption({ label: accountName })
  } else {
    if (!createIfMissing) throw new Error(`Missing fictional PayPal account ${accountName}`)
    await page.getByRole("button", { name: "Create new account", exact: true }).click()
    await page.getByLabel("New account name", { exact: true }).fill(accountName)
    await page.getByRole("button", { name: "Create PayPal account", exact: true }).click()
    await expect(accountSelect.locator("option:checked")).toHaveText(accountName)
  }
  await page.getByLabel("Statement file", { exact: true }).setInputFiles({
    name: filename,
    mimeType: "text/csv",
    buffer: fileBuffer(rows),
  })
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Mapping", exact: true })).toBeVisible()
  await page.getByLabel("Date format", { exact: true }).selectOption("%m/%d/%Y")
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Preview", exact: true })).toBeVisible()
}

async function capturePreviewMatrix(page: Page, info: TestInfo) {
  const preview = page.getByRole("region", { name: "PayPal interpretation preview", exact: true })
  const sourceDetails = preview.getByText("Original source cells", { exact: true })
  await sourceDetails.focus()
  await expect(sourceDetails).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(sourceDetails.locator("xpath=..")).toHaveAttribute("open", "")

  const capture = async (
    width: number,
    height: number,
    colorScheme: "light" | "dark",
    zoom: 1 | 2,
  ) => {
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ colorScheme })
    await page.evaluate((scale) => { document.documentElement.style.zoom = String(scale) }, zoom)
    await preview.scrollIntoViewIfNeeded()
    await page.evaluate(() => new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true)
    const next = page.getByRole("button", { name: "Continue", exact: true })
    const target = await next.boundingBox()
    expect(target?.height, `Continue target at ${width}px, ${zoom * 100}% zoom, ${colorScheme}`).toBeGreaterThanOrEqual(44)
    await expect(preview).toBeVisible()
    const suffix = `${width}x${height}-${zoom * 100}-percent-${colorScheme}`
    await page.screenshot({ path: info.outputPath(`fictional-paypal-import-preview-${suffix}.png`) })
  }
  for (const colorScheme of ["light", "dark"] as const) {
    await capture(1440, 900, colorScheme, 1)
    await capture(320, 800, colorScheme, 1)
    await capture(768, 900, colorScheme, 2)
  }
  await page.evaluate(() => { document.documentElement.style.zoom = "1" })
}

function digest(accountName: string, source: string) {
  const exactSource = source.startsWith("\uFEFF") ? source.slice(1) : source
  return createHash("sha256").update(`${accountName}\0${exactSource}`).digest("hex")
}

async function seedUnmatchedBankCharge(
  api: import("@playwright/test").APIRequestContext,
  url: string,
  accountName: string,
) {
  const account = await seedAccount(api, url, accountName)
  const source = "Date,Description,Amount\n2026-08-13,Fictional unrelated PayPal debit,-6.50\n"
  const previewResponse = await api.post(`${url}/api/preview`, {
    headers: { Origin: url },
    data: {
      source,
      account: account.name,
      mapping: {
        date: "Date",
        description: "Description",
        amount: "Amount",
        date_format: "%Y-%m-%d",
        expense_positive: false,
      },
    },
  })
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true)
  const preview = await previewResponse.json() as { token: string; rows: unknown[] }
  const commitResponse = await api.post(`${url}/api/commit`, {
    headers: { Origin: url },
    data: { token: preview.token, selected: preview.rows.map((_, index) => index) },
  })
  expect(commitResponse.ok(), await commitResponse.text()).toBe(true)
  return account
}

async function seedUnresolvedProblems(
  api: import("@playwright/test").APIRequestContext,
  url: string,
  count: number,
) {
  const name = "Fictional PayPal many-problems workspace"
  const accountResponse = await api.post(`${url}/api/accounts`, {
    headers: { Origin: url },
    data: {
      name,
      operation_id: randomBytes(16).toString("hex"),
      account_type: "paypal",
    },
  })
  expect(accountResponse.ok(), await accountResponse.text()).toBe(true)
  const account = (await accountResponse.json() as { account: { id: number; name: string; account_type: string } }).account
  expect(account).toMatchObject({ name, account_type: "paypal" })
  const rows: PayPalCsvRow[] = Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(2026, 8, index + 1))
    const dateText = [
      String(date.getUTCMonth() + 1).padStart(2, "0"),
      String(date.getUTCDate()).padStart(2, "0"),
      String(date.getUTCFullYear()),
    ].join("/")
    return {
      Date: dateText,
      Time: `${String(index % 24).padStart(2, "0")}:00:00`,
      TimeZone: "UTC",
      Name: `Fictional unresolved merchant ${index + 1} ${"長い証拠".repeat(8)}`,
      Type: "Fictional Unsupported Event",
      Status: "Completed",
      Currency: "CAD",
      Amount: "-0.25",
      Fees: "0.00",
      Total: "-0.25",
      Balance: "99.75",
      "Transaction ID": `FICTIONAL-MANY-PROBLEM-${index + 1}`,
    }
  })
  const previewResponse = await api.post(`${url}/api/preview`, {
    headers: { Origin: url },
    data: {
      source: paypalCsv(rows),
      account_id: account.id,
      mapping: { adapter: "paypal", date_format: "%m/%d/%Y" },
    },
  })
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true)
  const preview = await previewResponse.json() as { token: string; groups: unknown[]; counts: { unresolved: number } }
  expect(preview.groups).toHaveLength(count)
  expect(preview.counts.unresolved).toBe(count)
  const commitResponse = await api.post(`${url}/api/commit`, {
    headers: { Origin: url },
    data: { token: preview.token, selected: preview.groups.map((_, index) => index) },
  })
  expect(commitResponse.ok(), await commitResponse.text()).toBe(true)
  return { account, count }
}

async function expectTouchTarget(element: import("@playwright/test").Locator, label: string) {
  const box = await element.boundingBox()
  expect(Math.min(box?.width ?? 0, box?.height ?? 0), `${label} target size`).toBeGreaterThanOrEqual(44)
}

test("guided PayPal import is atomic, keyboard operable, responsive, and keeps ordinary review or pending funding out of the unreadable-activity questions", async ({ shell }, info) => {
  const { page, api, productionUrl } = shell
  const accountName = "Fictional UI PayPal workspace"
  const rows = cadPurchase("Fictional Cedar Books", "18.40", "FICTIONAL-UI-PURCHASE-1001")
  const source = paypalCsv(rows)
  const externalRequests: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "127.0.0.1")
      externalRequests.push(request.url())
  })

  await page.goto(`${productionUrl}/#imports`)
  await expect(page.getByRole("heading", { name: "File and account", exact: true })).toBeVisible()
  const format = page.getByLabel("Import format", { exact: true })
  await format.focus()
  await page.keyboard.press("End")
  await expect(format).toHaveValue("paypal")
  const accountSelect = page.getByLabel("Account", { exact: true })
  await page.getByRole("button", { name: "Create new account", exact: true }).click()
  await page.getByLabel("New account name", { exact: true }).fill(accountName)
  await page.getByRole("button", { name: "Create PayPal account", exact: true }).click()
  await expect(accountSelect.locator("option:checked")).toHaveText(accountName)
  const accounts = await savedAccounts(api, productionUrl)
  expect(accounts.find((account) => account.name === accountName)).toMatchObject({ account_type: "paypal" })

  await page.getByLabel("Statement file", { exact: true }).setInputFiles({
    name: "fictional-paypal-guided.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(source),
  })
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Mapping", exact: true })).toBeVisible()
  await page.getByLabel("Date format", { exact: true }).selectOption("%m/%d/%Y")
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Preview", exact: true })).toBeVisible()
  await expect(page.getByText("Preview groups: 1. Source rows retained: 2.", { exact: true })).toBeVisible()
  await expect(page.getByText("Purchases", { exact: true }).locator("..")).toContainText("1")
  await expect(page.getByText("Funding movements", { exact: true }).locator("..")).toContainText("1")
  const preview = page.getByRole("region", { name: "PayPal interpretation preview", exact: true })
  await expect(preview).toContainText("Fictional Cedar Books")
  await expect(preview).toContainText("Source rows: 2, 3")
  await capturePreviewMatrix(page, info)

  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Final check", exact: true })).toBeVisible()
  const commit = page.getByRole("button", { name: "Import all groups atomically", exact: true })
  await expect(commit).toBeVisible()
  const box = await commit.boundingBox()
  expect(box && Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
  await commit.focus()
  await expect(commit).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("status").filter({ hasText: /PayPal import finalized/ })).toBeVisible()
  expect(externalRequests).toEqual([])

  const account = accounts.find((item) => item.name === accountName)
  expect(account).toBeDefined()
  const saved = await (await api.get(`${productionUrl}/api/transactions`)).json() as Array<{
    account: string
    date: string
    description: string
    amount_cents: number
  }>
  expect(saved.filter((row) => row.account === accountName)).toMatchObject([
    { date: "2026-08-12", description: "Fictional Cedar Books", amount_cents: -1840 },
  ])

  const bank = await seedUnmatchedBankCharge(api, productionUrl, "Fictional UI unmatched bank account")
  await page.goto(`${productionUrl}/#transactions`)
  await page.getByRole("button", { name: "Fictional unrelated PayPal debit", exact: true }).click()
  const editor = page.getByRole("region", { name: "Transaction editor", exact: true })
  const transactionType = editor.getByLabel("Transaction type", { exact: true })
  await transactionType.selectOption({ label: "PayPal transfer" })
  await editor.getByRole("button", { name: "Save transaction", exact: true }).click()
  await expect(editor.getByRole("status", { name: "Transaction save status" }))
    .toContainText("Transaction saved.")
  await expect(editor).toContainText("PayPal funding movement is awaiting eligible bank evidence.")
  const bankRows = await (await api.get(`${productionUrl}/api/transactions`)).json() as Array<{
    account: string
    description: string
    amount_cents: number
    transaction_type: string
    paypal_transfer_status: string | null
  }>
  expect(bankRows.find((row) => row.account === bank.name)).toMatchObject({
    description: "Fictional unrelated PayPal debit",
    amount_cents: -650,
    transaction_type: "paypal_transfer",
    paypal_transfer_status: "pending",
  })

  await page.goto(`${productionUrl}/#review`)
  await page.getByRole("button", { name: "Run local categorization", exact: true }).click()
  await expect(page.getByRole("group", { name: "Review queue", exact: true }))
    .toContainText("Fictional Cedar Books", { timeout: 20_000 })
  await page.goto(`${productionUrl}/#inbox`)
  await expect(page.getByRole("status").filter({ hasText: /open\.$/ })).toBeVisible()
  await expect(page.getByRole("article", { name: "We couldn't read this PayPal activity" })).toHaveCount(0)
})

test("lost PayPal commit reply is resolved by exact import status without replaying the commit", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  const accountName = "Fictional PayPal lost-reply workspace"
  const rows = cadPurchase("Fictional lost-reply merchant", "6.25", "FICTIONAL-UI-LOST-2001")
  const source = paypalCsv(rows)
  await openPayPalSetup(page, productionUrl, accountName, rows, "fictional-paypal-lost-reply.csv")
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Final check", exact: true })).toBeVisible()

  let commits = 0
  await page.route("**/api/commit", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue()
      return
    }
    commits += 1
    await route.fetch()
    await route.abort("failed")
  })
  await page.getByRole("button", { name: "Import all groups atomically", exact: true }).click()
  await expect(page.getByText(/Import outcome uncertain/)).toBeVisible()
  const check = page.getByRole("button", { name: "Check PayPal import status", exact: true })
  await expect(check).toBeVisible()
  const accounts = await savedAccounts(api, productionUrl)
  const account = accounts.find((item) => item.name === accountName)
  expect(account).toBeDefined()
  const statusReads: URL[] = []
  page.on("request", (request) => {
    if (request.url().includes("/api/imports/status")) statusReads.push(new URL(request.url()))
  })
  await check.click()
  await expect(page.getByRole("status").filter({
    hasText: /The frozen PayPal file is finalized for account Fictional PayPal lost-reply workspace/,
  })).toBeVisible()
  await expect(page.getByText(/Do not commit it again/)).toBeVisible()
  expect(commits).toBe(1)
  expect(statusReads).toHaveLength(1)
  expect(statusReads[0].searchParams.get("account_id")).toBe(String(account?.id))
  expect(statusReads[0].searchParams.get("digest")).toBe(digest(accountName, source))
  const transactions = await (await api.get(`${productionUrl}/api/transactions`)).json() as Array<{
    account: string
    description: string
    amount_cents: number
  }>
  expect(transactions.filter((row) =>
    row.account === accountName && row.description === "Fictional lost-reply merchant" && row.amount_cents === -625,
  )).toHaveLength(1)
})

test("PayPal problem inspection is read-only across restart and clears only after a later export resolves its missing conversion evidence", async ({ shell }) => {
  const { page, api, productionUrl, restartBackend } = shell
  const accountName = "Fictional PayPal evidence recovery workspace"
  const initialRows: PayPalCsvRow[] = [{
    Date: "09/03/2026", Time: "14:00:00", TimeZone: "UTC", Name: "Fictional Harbor Supply",
    Type: "PreApproved Payment Bill User Payment", Status: "Completed", Currency: "USD",
    Amount: "-12.00", Fees: "0.00", Total: "-12.00",
    Balance: "88.00", "Transaction ID": "FICTIONAL-UI-RECOVER-3001",
    "Item Title": "Fictional brass clips",
  }, {
    Date: "09/03/2026", Time: "14:00:00", TimeZone: "UTC", Name: "Fictional Harbor Supply",
    Type: "Bank Deposit to PP Account ", Status: "Pending", Currency: "CAD",
    Amount: "16.20", Fees: "0.00", Total: "16.20",
    Balance: "100.00", "Transaction ID": "FICTIONAL-UI-RECOVER-FUNDING-3001",
  }]
  await openPayPalSetup(page, productionUrl, accountName, initialRows, "fictional-paypal-incomplete.csv")
  await expect(page.getByRole("region", { name: "PayPal interpretation preview", exact: true }))
    .toContainText("Unresolved")
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await page.getByRole("button", { name: "Import all groups atomically", exact: true }).click()
  await expect(page.getByRole("status").filter({ hasText: /PayPal import finalized/ })).toBeVisible()

  const initialProblems = await (await api.get(`${productionUrl}/api/paypal/problems`)).json() as {
    problems: Array<{ id: string; reason: string; summary: string; source_rows: number[] }>
  }
  expect(initialProblems.problems).toHaveLength(1)
  const problem = initialProblems.problems[0]
  expect(problem.source_rows).toEqual([2, 3])
  const writes: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST") writes.push(request.url())
  })

  await page.goto(`${productionUrl}/#inbox`)
  await expect(page.getByRole("article", { name: "We couldn't read this PayPal activity" })).toHaveCount(1)
  await page.goto(`${productionUrl}/#review?paypal-group=${encodeURIComponent(problem.id)}`)
  await expect(page.getByRole("heading", { name: "Retained PayPal group", exact: true })).toBeVisible()
  await expect(page.getByRole("region", { name: "Retained PayPal source rows", exact: true }))
    .toContainText("FICTIONAL-UI-RECOVER-3001")
  expect(writes).toEqual([])

  await restartBackend()
  await page.reload()
  await expect(page.getByRole("heading", { name: "Retained PayPal group", exact: true })).toBeVisible()
  await expect(page.getByRole("region", { name: "Retained PayPal source rows", exact: true }))
    .toContainText("Fictional brass clips")
  expect(writes).toEqual([])
  await page.getByRole("link", { name: "Return to Review", exact: true }).click()
  await page.getByRole("link", { name: "Imports", exact: true }).click()

  const completedRows: PayPalCsvRow[] = [
    initialRows[0],
    {
      Date: "09/03/2026", Time: "14:00:00", TimeZone: "UTC", Name: "Currency Conversion",
      Type: "General Currency Conversion", Status: "Completed", Currency: "CAD",
      Amount: "-16.20", Fees: "0.00", Total: "-16.20",
      Balance: "71.80", "Transaction ID": "FICTIONAL-UI-RECOVER-CAD-3001",
    },
    {
      Date: "09/03/2026", Time: "14:00:00", TimeZone: "UTC", Name: "Currency Conversion",
      Type: "General Currency Conversion", Status: "Completed", Currency: "USD",
      Amount: "12.00", Fees: "0.00", Total: "12.00",
      Balance: "83.80", "Transaction ID": "FICTIONAL-UI-RECOVER-USD-3001",
    },
    {
      Date: "09/03/2026", Time: "14:00:00", TimeZone: "UTC", Name: "Fictional Harbor Supply",
      Type: "Bank Deposit to PP Account ", Status: "Pending", Currency: "CAD",
      Amount: "16.20", Fees: "0.00", Total: "16.20",
      Balance: "100.00", "Transaction ID": "FICTIONAL-UI-RECOVER-FUNDING-3001",
    },
  ]
  await openPayPalSetup(
    page, productionUrl, accountName, completedRows, "fictional-paypal-conversion-followup.csv", false,
  )
  await expect(page.getByRole("region", { name: "PayPal interpretation preview", exact: true }))
    .toContainText("Fictional Harbor Supply")
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await page.getByRole("button", { name: "Import all groups atomically", exact: true }).click()
  await expect(page.getByRole("status").filter({ hasText: /PayPal import finalized/ })).toBeVisible()
  const writesBeforeInbox = writes.length
  await page.goto(`${productionUrl}/#inbox`)
  await expect(page.getByRole("article", { name: "What category is Fictional Harbor Supply?" })).toBeVisible()
  await expect(page.getByRole("article", { name: "We couldn't read this PayPal activity" })).toHaveCount(0)
  expect(writes).toHaveLength(writesBeforeInbox)

  const resolved = await (await api.get(
    `${productionUrl}/api/paypal/groups?id=${encodeURIComponent(problem.id)}`,
  )).json() as {
    id: string
    status: string
    kind: string
    transaction_ids: number[]
    rows: Array<{ import_id: number; source_row: number }>
  }
  expect(resolved).toMatchObject({ id: problem.id, status: "resolved", kind: "purchase" })
  expect(resolved.transaction_ids).toHaveLength(1)
  expect(resolved.rows).toHaveLength(6)
  expect(new Set(resolved.rows.map((row) => row.import_id)).size).toBe(2)
})

test("50 unreadable PayPal groups become 50 inbox questions that stay inside a phone viewport", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  const { count } = await seedUnresolvedProblems(api, productionUrl, 50)
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto(`${productionUrl}/#inbox`)
  await expect(page.getByRole("status").filter({ hasText: `${count} questions open.` })).toBeVisible()
  await expect(page.getByRole("article")).toHaveCount(count)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await expectTouchTarget(page.getByRole("button", { name: "Later" }).first(), "Later")
})
