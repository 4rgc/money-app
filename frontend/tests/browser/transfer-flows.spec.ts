import type { APIRequestContext, Locator, Page } from "@playwright/test"
import { test, expect } from "./fixtures"
import { seedAccount, type Account } from "./account-helpers"

type Workspace = { api: APIRequestContext; page: Page; productionUrl: string }
type LedgerRow = {
  id: number
  import_id: number
  source_row: number
  account: string
  date: string
  description: string
  amount_cents: number
  kind: string
  category: string
  irregular: boolean | number
  group_name: string
  transaction_type: string
  transfer_status: "legacy" | "unpaired" | "paired" | null
  paired_transaction_id: number | null
  review_version: number
}
type TransferRule = {
  id: number
  description: string
  account_scope: string
  institution_scope: string
  kind: string
  active: 0 | 1
  revision: number
  match_scope: "exact" | "branches"
}
type ReviewFields = { kind: string; category: string; irregular: boolean; group_name: string }

const editor = (page: Page) => page.getByRole("region", { name: "Transaction editor", exact: true })
const typeRulesUrl = (url: string) => `${url}/api/transaction-type-rules`

async function choose(page: Page, control: Locator, value: string) {
  if (await control.evaluate((element) => element instanceof HTMLSelectElement)) {
    await control.selectOption({ label: value })
  } else {
    await control.click()
    await page.getByRole("option", { name: value, exact: true }).click()
  }
}

async function post(shell: Workspace, path: string, data: unknown) {
  const response = await shell.api.post(`${shell.productionUrl}${path}`, {
    headers: { Origin: shell.productionUrl }, data,
  })
  expect(response.ok(), await response.text()).toBe(true)
  return response.json()
}

async function importedRows(shell: Workspace): Promise<LedgerRow[]> {
  const response = await shell.api.get(`${shell.productionUrl}/api/transactions`)
  expect(response.ok()).toBe(true)
  return response.json() as Promise<LedgerRow[]>
}

async function transferQueue(shell: Workspace): Promise<LedgerRow[]> {
  const response = await shell.api.get(`${shell.productionUrl}/api/transfers`)
  expect(response.ok()).toBe(true)
  return response.json() as Promise<LedgerRow[]>
}

async function rules(shell: Workspace): Promise<TransferRule[]> {
  const response = await shell.api.get(typeRulesUrl(shell.productionUrl))
  expect(response.ok()).toBe(true)
  return ((await response.json()) as { rules: TransferRule[] }).rules
}

async function importRecord(
  shell: Workspace,
  account: Account,
  description: string,
  amount: string,
  date = "2026-03-10",
) {
  const source = [
    "Date,Description,Amount",
    `${date},${description},${amount}`,
  ].join("\n")
  const preview = await post(shell, "/api/preview", {
    source, account: account.name,
    mapping: { date: "Date", description: "Description", amount: "Amount", date_format: "%Y-%m-%d", expense_positive: false },
  }) as { token: string; rows: unknown[] }
  await post(shell, "/api/commit", { token: preview.token, selected: preview.rows.map((_, index) => index) })
  const rows = await importedRows(shell)
  const row = rows.find((item) =>
    item.account === account.name && item.description === description && item.date === date)
  if (!row) throw new Error(`Missing imported fictional transaction: ${description}`)
  return row
}

async function classifyTransfer(shell: Workspace, row: LedgerRow, category = "Other") {
  const expected: ReviewFields = {
    kind: row.kind, category: row.category,
    irregular: Boolean(row.irregular), group_name: row.group_name,
  }
  const updated = await post(shell, "/api/update", {
    id: row.id, expected, expected_review_version: row.review_version,
    changes: { kind: "transfer", category, irregular: expected.irregular, group_name: expected.group_name },
  }) as { review: ReviewFields; transaction_type: string; transfer_status: string | null }
  expect(updated.review).toMatchObject({ kind: "expense", category })
  expect(updated.transaction_type).toBe("transfer")
  return updated
}

async function startReview(shell: Workspace) {
  const { page, productionUrl } = shell
  await page.goto(`${productionUrl}/#review`)
  await page.getByRole("button", { name: "Run local categorization", exact: true }).click()
}

async function confirmTransferInReview(
  shell: Workspace,
  description: string,
  { learn = true }: { learn?: boolean } = {},
) {
  const { page } = shell
  await startReview(shell)
  await expect(page.getByRole("heading", { name: description, exact: true })).toBeVisible({ timeout: 20_000 })
  await choose(page, page.getByRole("combobox", { name: "Transaction type", exact: true }), "Transfer")
  if (learn) {
    const learning = page.getByRole("checkbox", {
      name: /^Reuse confirmed type and category for matching descriptions/,
    })
    await expect(learning).toBeChecked()
  } else {
    const learning = page.getByRole("checkbox", {
      name: /^Reuse confirmed type and category for matching descriptions/,
    })
    await expect(learning).toBeVisible()
    await learning.uncheck()
  }
  await page.getByRole("button", { name: "Confirm this group", exact: true }).click()
  await expect(page.getByText(/directly confirmed/)).toBeVisible()
}

async function openTransfers(shell: Workspace) {
  const { page, productionUrl } = shell
  await page.goto(`${productionUrl}/#review`)
  await page.getByRole("group", { name: "Review queue", exact: true })
    .getByRole("button", { name: "Transfers", exact: true }).click()
}

async function transferCategoryEditor(page: Page, row: LedgerRow) {
  const item = page.getByRole("listitem").filter({ hasText: row.description })
  await expect(item).toBeVisible()
  return item
}

test("a later Review-confirmed opposite leg pairs an earlier unmatched Transfer and preserves both source records", async ({ shell }) => {
  const checking = await seedAccount(shell.api, shell.productionUrl, "Fictional transfer checking")
  const savings = await seedAccount(shell.api, shell.productionUrl, "Fictional transfer savings")
  const debit = await importRecord(shell, checking, "Fictional transfer to savings", "-42.17")
  await classifyTransfer(shell, debit)
  expect(await transferQueue(shell)).toMatchObject([
    { id: debit.id, amount_cents: -4217, transaction_type: "transfer", transfer_status: "unpaired" },
  ])

  const credit = await importRecord(shell, savings, "Fictional transfer from checking", "42.17")
  await confirmTransferInReview(shell, credit.description)
  const saved = await importedRows(shell)
  expect(saved.find((row) => row.id === debit.id)).toMatchObject({
    amount_cents: -4217, transaction_type: "transfer", transfer_status: "paired",
    paired_transaction_id: credit.id,
  })
  expect(saved.find((row) => row.id === credit.id)).toMatchObject({
    amount_cents: 4217, transaction_type: "transfer", transfer_status: "paired",
    paired_transaction_id: debit.id,
  })
  for (const original of [debit, credit]) {
    const current = saved.find((row) => row.id === original.id)
    expect(current).toMatchObject({
      import_id: original.import_id, source_row: original.source_row, account: original.account,
      date: original.date, description: original.description, amount_cents: original.amount_cents,
    })
  }
  expect(await transferQueue(shell)).toEqual([])
  const summary = await shell.api.get(`${shell.productionUrl}/api/summary?month=&all=1`)
  expect((await summary.json()).total_cents).toBe(0)
})

test("a confirmed type rule is reused on a later same-account import and pairing checks the already-unmatched leg", async ({ shell }) => {
  const checking = await seedAccount(shell.api, shell.productionUrl, "Fictional learned-transfer checking")
  const savings = await seedAccount(shell.api, shell.productionUrl, "Fictional learned-transfer savings")
  const incoming = await importRecord(shell, savings, "Fictional transfer credit rule", "27.50")
  await classifyTransfer(shell, incoming)
  expect(await transferQueue(shell)).toHaveLength(1)

  const outgoing = await importRecord(shell, checking, "Fictional transfer debit rule", "-27.50")
  await confirmTransferInReview(shell, outgoing.description)
  const savedRule = (await rules(shell)).find((rule) => rule.kind === "transfer")
  expect(savedRule).toMatchObject({ kind: "transfer", active: 1, match_scope: "exact" })

  const repeatedCredit = await importRecord(shell, savings, "Fictional future opposite leg", "8.25", "2026-03-11")
  await classifyTransfer(shell, repeatedCredit)
  const repeatedDebit = await importRecord(shell, checking, "Fictional transfer debit rule", "-8.25", "2026-03-11")
  expect(repeatedDebit.transaction_type).toBe("transfer")
  const saved = await importedRows(shell)
  expect(saved.find((row) => row.id === repeatedCredit.id)).toMatchObject({
    transfer_status: "paired", paired_transaction_id: repeatedDebit.id,
  })
  expect(saved.find((row) => row.id === repeatedDebit.id)).toMatchObject({
    transfer_status: "paired", paired_transaction_id: repeatedCredit.id,
  })
})

test("an unmatched incoming Transfer offsets its editable category, while outgoing defaults to Other", async ({ shell }) => {
  const account = await seedAccount(shell.api, shell.productionUrl, "Fictional friend repayment account")
  const repayment = await importRecord(shell, account, "Fictional friend meal repayment", "12.00")
  await classifyTransfer(shell, repayment)
  expect((await transferQueue(shell)).find((row) => row.id === repayment.id)).toMatchObject({
    amount_cents: 1200, transaction_type: "transfer", transfer_status: "unpaired", category: "Other",
  })

  await openTransfers(shell)
  const item = await transferCategoryEditor(shell.page, repayment)
  await choose(shell.page, item.getByRole("combobox", { name: /^Category for transfer\b/ }), "Dining")
  await item.getByRole("button", { name: "Save category", exact: true }).click()
  await expect(item.getByRole("status")).toContainText(/saved/i)
  expect((await transferQueue(shell)).find((row) => row.id === repayment.id)).toMatchObject({
    amount_cents: 1200, transaction_type: "transfer", transfer_status: "unpaired", category: "Dining",
  })

  const outgoing = await importRecord(shell, account, "Fictional transfer with no match", "-6.50")
  await classifyTransfer(shell, outgoing)
  expect((await transferQueue(shell)).find((row) => row.id === outgoing.id)).toMatchObject({
    amount_cents: -650, transaction_type: "transfer", transfer_status: "unpaired", category: "Other",
  })
  const report = await shell.api.get(`${shell.productionUrl}/api/summary?month=&all=1`)
  expect((await report.json()).categories).toMatchObject({ Dining: -1200, Other: 650 })
  expect((await report.json()).total_cents).toBe(-550)
})

test("one-off Transfer confirmation with learning disabled does not create reusable type knowledge", async ({ shell }) => {
  const account = await seedAccount(shell.api, shell.productionUrl, "Fictional one-off transfer account")
  const row = await importRecord(shell, account, "Fictional one-time transfer", "-3.14")
  await confirmTransferInReview(shell, row.description, { learn: false })
  expect((await rules(shell)).filter((rule) => rule.kind === "transfer")).toEqual([])
  expect((await importedRows(shell)).find((item) => item.id === row.id)).toMatchObject({
    transaction_type: "transfer", transfer_status: "unpaired",
  })
})

test("saved Transfer type rule can be inspected, previewed, and disabled without changing the original manual decision", async ({ shell }, info) => {
  const account = await seedAccount(shell.api, shell.productionUrl, "Fictional type-rule review account")
  const original = await importRecord(shell, account, "Fictional remembered transfer", "-14.00")
  await confirmTransferInReview(shell, original.description)
  const rule = (await rules(shell)).find((item) => item.kind === "transfer")
  expect(rule).toMatchObject({ kind: "transfer", active: 1, account_scope: account.name })

  const derived = await importRecord(shell, account, original.description, "-15.00", "2026-03-11")
  expect(derived.transaction_type).toBe("transfer")
  expect(derived.transfer_status).toBe("unpaired")

  await shell.page.getByRole("link", { name: "Rules", exact: true }).click()
  await expect(shell.page.getByRole("heading", { name: "Saved transaction type rules", exact: true })).toBeVisible()
  await shell.page.getByRole("button", { name: new RegExp(`^${original.description} Transfer · Active$`, "i") }).click()
  const details = shell.page.getByRole("region", { name: "Transaction type rule details", exact: true })
  await expect(details.getByText("Transfer", { exact: true })).toBeVisible()
  await shell.page.setViewportSize({ width: 1440, height: 900 })
  const captureTypeRule = async (colorScheme: "light" | "dark", state: "saved" | "disable-preview") => {
    await shell.page.emulateMedia({ colorScheme })
    await details.evaluate((element) => element.scrollIntoView({ block: "start" }))
    await shell.page.evaluate(() => new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect(details).toBeInViewport()
    await shell.page.screenshot({
      path: info.outputPath(`fictional-transfer-type-rules-1440x900-${state}-${colorScheme}.png`),
    })
  }
  for (const colorScheme of ["light", "dark"] as const) {
    await captureTypeRule(colorScheme, "saved")
    await expect(details.getByText("Saved type", { exact: true })).toBeVisible()
    await expect(details.getByText("Status", { exact: true })).toBeVisible()
    await expect(details.locator("dl").first().getByText("Account", { exact: true })).toBeVisible()
    await expect(details.getByText("Direction", { exact: true })).toBeVisible()
    await expect(details).toContainText(new RegExp(original.description, "i"))
    await expect(details).toContainText(account.name)
    await expect(details).toContainText("Active")
    await expect(details).toContainText("outflow")
    await expect(details.getByRole("button", { name: "Disable rule", exact: true })).toBeVisible()
  }

  let updateRequests = 0
  const previewRequests: { rule_id: number; revision: number; action: string }[] = []
  shell.page.on("request", (request) => {
    if (request.url().endsWith("/api/transaction-type-rules/update") && request.method() === "POST")
      updateRequests += 1
    if (request.url().endsWith("/api/transaction-type-rules/preview") && request.method() === "POST")
      previewRequests.push(request.postDataJSON() as { rule_id: number; revision: number; action: string })
  })
  await details.getByRole("button", { name: "Disable rule", exact: true }).click()
  await expect(details.getByRole("button", { name: "Preview type rule change", exact: true })).toBeEnabled()
  for (const colorScheme of ["light", "dark"] as const) {
    await captureTypeRule(colorScheme, "disable-preview")
    await expect(details.getByRole("button", { name: "Preview type rule change", exact: true })).toBeVisible()
    await expect(details.getByRole("button", { name: "Apply previewed type rule change", exact: true })).toBeVisible()
  }
  await details.getByRole("button", { name: "Preview type rule change", exact: true }).click()
  await expect.poll(() => previewRequests.length).toBe(1)
  expect(previewRequests[0]).toMatchObject({ rule_id: rule?.id, revision: rule?.revision, action: "disable" })
  await expect(details.getByText("Preview: 0 pending, 1 derived, 1 protected decisions.", { exact: true })).toBeVisible()
  expect(updateRequests).toBe(0)
  await details.getByRole("button", { name: "Apply previewed type rule change", exact: true }).click()
  await expect.poll(() => updateRequests).toBe(1)
  await expect(shell.page.getByText(/type rule change saved/i)).toBeVisible()
  expect((await rules(shell)).find((item) => item.id === rule?.id)?.active).toBe(0)

  const saved = await importedRows(shell)
  expect(saved.find((item) => item.id === original.id)).toMatchObject({
    transaction_type: "transfer", transfer_status: "unpaired",
  })
  expect(saved.find((item) => item.id === derived.id)).toMatchObject({
    transaction_type: "expense", transfer_status: null,
  })
  const later = await importRecord(shell, account, original.description, "16.00", "2026-03-12")
  expect(later.transaction_type).toBe("income")
  expect(later.transfer_status).toBeNull()
})

test("pairing requires a unique exact amount across different owned accounts", async ({ shell }) => {
  const checking = await seedAccount(shell.api, shell.productionUrl, "Fictional collision checking")
  const savings = await seedAccount(shell.api, shell.productionUrl, "Fictional collision savings")
  const reserve = await seedAccount(shell.api, shell.productionUrl, "Fictional collision reserve")
  const debit = await importRecord(shell, checking, "Fictional ambiguous debit", "-19.99")
  const creditOne = await importRecord(shell, savings, "Fictional ambiguous credit one", "19.99")
  const creditTwo = await importRecord(shell, reserve, "Fictional ambiguous credit two", "19.99")
  await classifyTransfer(shell, creditOne)
  await classifyTransfer(shell, creditTwo)
  await classifyTransfer(shell, debit)
  const queue = await transferQueue(shell)
  expect(queue.map((row) => row.id).sort()).toEqual([debit.id, creditOne.id, creditTwo.id].sort())
  expect((await importedRows(shell)).filter((row) => [debit.id, creditOne.id, creditTwo.id].includes(row.id))
    .every((row) => row.transfer_status === "unpaired")).toBe(true)

  const sameAccountDebit = await importRecord(shell, checking, "Fictional same-account debit", "-5.00", "2026-03-12")
  const sameAccountCredit = await importRecord(shell, checking, "Fictional same-account credit", "5.00", "2026-03-13")
  await classifyTransfer(shell, sameAccountDebit)
  await classifyTransfer(shell, sameAccountCredit)
  expect((await importedRows(shell)).filter((row) => [sameAccountDebit.id, sameAccountCredit.id].includes(row.id))
    .every((row) => row.transfer_status === "unpaired")).toBe(true)

  const near = await importRecord(shell, savings, "Fictional near amount", "19.98", "2026-03-14")
  await classifyTransfer(shell, near)
  expect((await importedRows(shell)).find((row) => row.id === near.id)?.transfer_status).toBe("unpaired")
})

test("cross-tab stale review cannot replace a paired leg and retains its draft for recovery", async ({ shell }) => {
  const checking = await seedAccount(shell.api, shell.productionUrl, "Fictional conflict checking")
  const savings = await seedAccount(shell.api, shell.productionUrl, "Fictional conflict savings")
  const debit = await importRecord(shell, checking, "Fictional conflict transfer debit", "-31.00")
  const credit = await importRecord(shell, savings, "Fictional conflict transfer credit", "31.00")
  await classifyTransfer(shell, debit)

  const secondTab = await shell.page.context().newPage()
  await secondTab.goto(`${shell.productionUrl}/#transactions`)
  await secondTab.getByRole("button", { name: debit.description, exact: true }).click()
  await editor(secondTab).getByRole("textbox", { name: "Category", exact: true }).fill("My saved stale draft")
  await secondTab.getByRole("button", { name: "Refresh transactions", exact: true }).click()
  await expect(editor(secondTab).getByRole("textbox", { name: "Category", exact: true })).toHaveValue("My saved stale draft")

  // Accepting the opposite leg pairs both records and advances the drafted leg's revision.
  await classifyTransfer(shell, credit)
  await editor(secondTab).getByRole("button", { name: "Save transaction", exact: true }).click()
  await expect(editor(secondTab).getByRole("status", { name: "Transaction save status" })).toContainText(/changed in another tab/i)
  await expect(editor(secondTab).getByRole("textbox", { name: "Category", exact: true })).toHaveValue("My saved stale draft")
  await expect((await importedRows(shell)).find((row) => row.id === debit.id)).toMatchObject({
    transaction_type: "transfer", transfer_status: "paired",
  })
  await secondTab.close()
})

test("a lost Transfer-category reply remains locked across routes and reload verifies saved state without replay", async ({ shell }) => {
  const checking = await seedAccount(shell.api, shell.productionUrl, "Fictional lost-reply transfer account")
  const row = await importRecord(shell, checking, "Fictional lost-reply transfer", "9.00")
  await classifyTransfer(shell, row)
  await openTransfers(shell)
  const item = await transferCategoryEditor(shell.page, row)
  const category = item.getByRole("combobox", { name: /^Category for transfer\b/ })
  await category.selectOption("Dining")

  let writes = 0
  await shell.page.route("**/api/update", async (route) => {
    if (route.request().method() !== "POST" ||
        (route.request().postDataJSON() as { id?: number }).id !== row.id) {
      await route.continue()
      return
    }
    writes += 1
    await route.fetch()
    await route.abort("failed")
  })
  await item.getByRole("button", { name: "Save category", exact: true }).click()
  await expect(shell.page.getByRole("alert")).toContainText("Transfer save outcome unknown")
  await expect(category).toBeDisabled()
  expect(writes).toBe(1)

  await shell.page.getByRole("link", { name: "Overview", exact: true }).click()
  await shell.page.getByRole("link", { name: "Review", exact: true }).click()
  await shell.page.getByRole("group", { name: "Review queue", exact: true })
    .getByRole("button", { name: "Transfers", exact: true }).click()
  const returnedItem = await transferCategoryEditor(shell.page, row)
  const retainedCategory = returnedItem.getByRole("combobox", { name: /^Category for transfer\b/ })
  await expect(retainedCategory).toHaveValue("Dining")
  await expect(retainedCategory).toBeDisabled()
  await shell.page.getByRole("button", { name: "Reload saved state", exact: true }).click()
  await expect(shell.page.getByText(/Current saved values match the submitted Transfer snapshot/)).toBeVisible()
  await expect(shell.page.getByText(/does not establish which request saved it; the write was not replayed/)).toBeVisible()
  await expect(retainedCategory).toBeEnabled()
  const saveCategory = returnedItem.getByRole("button", { name: "Save category", exact: true })
  await expect(saveCategory).toBeDisabled()
  await retainedCategory.selectOption("Groceries")
  await expect(saveCategory).toBeEnabled()
  expect(writes).toBe(1)
  expect((await importedRows(shell)).find((item) => item.id === row.id)).toMatchObject({
    transaction_type: "transfer", transfer_status: "unpaired", category: "Dining",
  })
})

test("Transfers queue supports keyboard use at narrow width and both color schemes", async ({ shell }, info) => {
  const checking = await seedAccount(shell.api, shell.productionUrl, "Fictional accessible transfer checking")
  const rows = [
    await importRecord(shell, checking, "Fictional accessible unmatched transfer one", "4.00"),
    await importRecord(shell, checking, "Fictional accessible unmatched transfer two", "-5.00", "2026-03-11"),
    await importRecord(shell, checking, "Fictional accessible unmatched transfer three", "6.00", "2026-03-12"),
  ]
  for (const row of rows) await classifyTransfer(shell, row)
  await openTransfers(shell)
  const collection = shell.page.getByRole("heading", { name: "Unmatched Transfers", exact: true })
    .locator("xpath=../../..")
  const scrollRegion = shell.page.getByRole("region", { name: "Scrollable unmatched Transfers", exact: true })
  const lastItem = await transferCategoryEditor(shell.page, rows[2])
  const category = lastItem.getByRole("combobox", { name: /^Category for transfer\b/ })
  const save = lastItem.getByRole("button", { name: "Save category", exact: true })

  const captureQueue = async (
    width: number, height: number, colorScheme: "light" | "dark", zoom: 1 | 2, filename: string,
  ) => {
    await shell.page.setViewportSize({ width, height })
    await shell.page.emulateMedia({ colorScheme })
    await shell.page.evaluate((scale) => { document.documentElement.style.zoom = String(scale) }, zoom)
    await collection.scrollIntoViewIfNeeded()
    await shell.page.evaluate(() => new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await category.scrollIntoViewIfNeeded()
    await expect(category).toBeVisible()
    await save.scrollIntoViewIfNeeded()
    await expect(save).toBeVisible()
    const overflow = await shell.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(overflow, `horizontal overflow at ${width}px, ${zoom * 100}% zoom, ${colorScheme} mode`).toBe(false)
    await collection.scrollIntoViewIfNeeded()
    await scrollRegion.evaluate((element) => { element.scrollTop = 0 })
    await shell.page.evaluate(() => new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await shell.page.screenshot({ path: info.outputPath(filename) })
  }

  for (const colorScheme of ["light", "dark"] as const) {
    await captureQueue(1440, 900, colorScheme, 1, `fictional-transfer-queue-1440x900-${colorScheme}.png`)
    await captureQueue(320, 800, colorScheme, 1, `fictional-transfer-queue-320x800-${colorScheme}.png`)
    await captureQueue(768, 900, colorScheme, 2, `fictional-transfer-queue-768x900-200-percent-${colorScheme}.png`)
  }

  await shell.page.setViewportSize({ width: 320, height: 800 })
  await shell.page.emulateMedia({ colorScheme: "light" })
  await shell.page.evaluate(() => { document.documentElement.style.zoom = "1" })
  await category.scrollIntoViewIfNeeded()
  await category.focus()
  await expect(category).toBeFocused()
  await shell.page.keyboard.press("Home")
  await expect(category).toHaveValue("Dining")
  const targetSizes = await Promise.all([category, save].map(async (control) => {
    const box = await control.boundingBox()
    return box ? Math.min(box.width, box.height) : 0
  }))
  expect(targetSizes.every((size) => size >= 44)).toBe(true)
  await shell.page.keyboard.press("Tab")
  await expect(save).toBeEnabled()
  await expect(save).toBeFocused()
  await shell.page.keyboard.press("Enter")
  await expect(lastItem.getByRole("status")).toContainText(/saved/i)
  await lastItem.scrollIntoViewIfNeeded()
  await expect(lastItem).toBeInViewport()
  await category.scrollIntoViewIfNeeded()
  await expect(category).toBeInViewport()
  await save.scrollIntoViewIfNeeded()
  await expect(save).toBeInViewport()
})
