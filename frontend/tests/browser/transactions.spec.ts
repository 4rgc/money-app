import type { APIRequestContext, Page } from "@playwright/test"
import { test, expect } from "./fixtures"
import { parseTransactions, type ReviewFields, type Transaction } from "../../src/lib/api/ledger"

type Workspace = { api: APIRequestContext; page: Page; productionUrl: string }
const account = "Fictional transactions checking"
const review = (row: ReviewFields): ReviewFields => ({
  kind: row.kind, category: row.category, irregular: row.irregular, group_name: row.group_name,
})
const editor = (page: Page) => page.getByRole("region", { name: "Transaction editor", exact: true })
const save = (page: Page) => editor(page).getByRole("button", { name: "Save transaction", exact: true })
const status = (page: Page) => editor(page).getByRole("status", { name: "Transaction save status" })

async function post(shell: Workspace, path: string, data: unknown) {
  const response = await shell.api.post(`${shell.productionUrl}${path}`, {
    headers: { Origin: shell.productionUrl }, data,
  })
  expect(response.ok(), await response.text()).toBe(true)
  return response.json()
}

async function rows(shell: Workspace) {
  const response = await shell.api.get(`${shell.productionUrl}/api/transactions`)
  expect(response.ok()).toBe(true)
  return parseTransactions(await response.json()).sort((a, b) => a.id - b.id)
}

type ImportRow = { description: string; amount?: string; date?: string; notes?: string; reference?: string }
function importer(shell: Workspace) {
  let batch = 0
  return async (records: ImportRow[], targetAccount = account, institution = "") => {
    batch += 1
    const quote = (value: string) => `"${value.replaceAll('"', '""')}"`
    const source = [
      "Booked,Original description,Signed amount,Extra notes,Reference",
      ...records.map((row, index) => [
        row.date ?? `2026-${String(batch).padStart(2, "0")}-${String(index + 1).padStart(2, "0")}`,
        row.description, row.amount ?? "-12.34", row.notes ?? "Fictional extra field",
        row.reference ?? `fictional-${batch}-${index}`,
      ].map(quote).join(",")),
    ].join("\n")
    const preview = await post(shell, "/api/preview", {
      source, account: targetAccount,
      mapping: {
        date: "Booked", description: "Original description", amount: "Signed amount",
        date_format: "%Y-%m-%d", expense_positive: false, institution,
      },
    }) as { token: string; rows: unknown[] }
    await post(shell, "/api/commit", {
      token: preview.token, selected: preview.rows.map((_, index) => index),
    })
    return rows(shell)
  }
}

async function update(shell: Workspace, row: Transaction, changes: Partial<ReviewFields>) {
  await post(shell, "/api/update", { id: row.id, changes: { ...review(row), ...changes }, expected: review(row) })
}

async function open(shell: Workspace, row: Transaction, hash = "#transactions") {
  await shell.page.goto(`${shell.productionUrl}/${hash}`)
  await select(shell.page, row)
}

async function select(page: Page, row: Transaction) {
  await page.getByTestId(`transaction-row-${row.id}`).getByRole("button", { name: row.description, exact: true }).click()
  await expect(editor(page)).toHaveAttribute("data-transaction-id", String(row.id))
}

async function saved(page: Page) {
  await save(page).click()
  await expect(status(page)).toContainText("Transaction saved.")
  await expect(save(page)).toBeEnabled()
}

function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release }
}

async function renderCheckpoint(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
}

test("independent review edits persist freeform category, regularity and group without changing imported cents or learning", async ({ shell }) => {
  const [row] = await importer(shell)([{ description: "Fictional independent review", amount: "-0.29" }])
  await open(shell, row)
  await editor(shell.page).getByRole("textbox", { name: "Category", exact: true }).fill("Fictional custom supplies")
  await saved(shell.page)
  let current = (await rows(shell))[0]
  expect(review(current)).toEqual({ ...review(row), category: "Fictional custom supplies" })
  await editor(shell.page).getByRole("checkbox", { name: "Irregular expense", exact: true }).check()
  await saved(shell.page)
  expect(review((await rows(shell))[0])).toEqual({ ...review(current), irregular: true })
  current = (await rows(shell))[0]
  await editor(shell.page).getByRole("textbox", { name: "Group", exact: true }).fill("Fictional winter project")
  await saved(shell.page)
  expect(review((await rows(shell))[0])).toEqual({ ...review(current), group_name: "Fictional winter project" })
  await editor(shell.page).getByRole("combobox", { name: "Transaction type", exact: true }).selectOption("income")
  await saved(shell.page)
  current = (await rows(shell))[0]
  expect(current).toMatchObject({
    kind: "income", category: "Fictional custom supplies", irregular: true,
    group_name: "Fictional winter project", amount_cents: -29,
    description: row.description, date: row.date, import_id: row.import_id, source_row: row.source_row,
  })
  await expect(editor(shell.page).getByRole("textbox", { name: "Category", exact: true })).toBeHidden()
  await expect(editor(shell.page).getByText("Use this decision again · optional", { exact: true })).toHaveCount(0)
  const resolution = await shell.api.get(`${shell.productionUrl}/api/merchant-rules/resolve?description=${encodeURIComponent(row.description)}&account=${encodeURIComponent(account)}&institution=`)
  expect(await resolution.json()).toBeNull()
  expect(await (await shell.api.get(`${shell.productionUrl}/api/user-merchants`)).json()).toEqual([])
  expect(await (await shell.api.get(`${shell.productionUrl}/api/categorization/rules?source=ledger`)).json()).toEqual({ rules: [] })
  await shell.page.reload()
  await select(shell.page, row)
  await expect(editor(shell.page).getByRole("combobox", { name: "Transaction type" })).toHaveValue("income")
  await expect(editor(shell.page).getByRole("checkbox", { name: "Irregular expense" })).toBeChecked()
  await expect(editor(shell.page).getByRole("textbox", { name: "Group", exact: true })).toHaveValue("Fictional winter project")
})

test("unmatched Transfer counts in Other while trades and contributions stay excluded with signed cents", async ({ shell }) => {
  const imported = await importer(shell)([
    { description: "Fictional transfer", amount: "-10.01" },
    { description: "Fictional investment", amount: "-20.02" },
    { description: "Fictional contribution", amount: "-30.03" },
  ])
  await shell.page.goto(`${shell.productionUrl}/#transactions`)
  for (const [index, kind] of ["transfer", "investment", "contribution"].entries()) {
    await select(shell.page, imported[index])
    await editor(shell.page).getByRole("combobox", { name: "Transaction type" }).selectOption(kind)
    if (kind === "transfer") {
      await expect(editor(shell.page)).toContainText("Unmatched Transfer counts as an expense or expense offset")
    } else {
      await expect(editor(shell.page)).toContainText("is excluded from spending")
    }
    await saved(shell.page)
  }
  expect((await rows(shell)).map((row) => row.amount_cents)).toEqual([-1001, -2002, -3003])
  const savedRows = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()
  const transfer = savedRows.find((row: { description: string }) => row.description === "Fictional transfer")
  const investment = savedRows.find((row: { description: string }) => row.description === "Fictional investment")
  const contribution = savedRows.find((row: { description: string }) => row.description === "Fictional contribution")
  expect(transfer).toMatchObject({
    kind: "expense", transaction_type: "transfer", transfer_status: "unpaired",
    category: "Other", amount_cents: -1001,
  })
  expect(investment).toMatchObject({ transaction_type: "investment", amount_cents: -2002 })
  expect(contribution).toMatchObject({ transaction_type: "contribution", amount_cents: -3003 })
  const summary = await shell.api.get(`${shell.productionUrl}/api/summary?month=&all=1`)
  expect((await summary.json()).total_cents).toBe(1001)
  expect((await summary.json()).categories).toMatchObject({ Other: 1001 })
})

test("combined saved-value filters support merchant OR description text, inclusive dates and absolute exact CAD bounds, chips and Clear all", async ({ shell }) => {
  const add = importer(shell)
  const imported = await add([
    { description: "Fictional target description", date: "2026-06-10", amount: "-12.34" },
    { description: "Fictional alternate", date: "2026-06-10", amount: "-12.35" },
    { description: "Fictional outside date", date: "2026-05-10", amount: "-12.34" },
  ])
  await add([{ description: "Fictional other account", date: "2026-06-10", amount: "-12.34" }], "Fictional savings")
  for (const row of await rows(shell)) await update(shell, row, { category: "Fictional equipment", irregular: true })
  const merchant = await post(shell, "/api/merchants", { name: "Fictional Searchable Identity", country: "CA" }) as { source: string; id: string }
  await post(shell, "/api/merchant-rules", {
    scope: "exact_description", value: "Fictional identity-only", merchant: { source: merchant.source, id: merchant.id },
    category: "", account,
  })
  await add([{ description: "Fictional identity-only", date: "2026-07-01" }])
  await shell.page.goto(`${shell.productionUrl}/#transactions`)
  await shell.page.getByLabel("Search transactions", { exact: true }).fill("SEARCHABLE IDENTITY")
  await expect(shell.page.getByRole("region", { name: "Transaction results" }).getByRole("row")).toHaveCount(2)
  await shell.page.getByLabel("Search transactions", { exact: true }).fill("fictional")
  await shell.page.getByText("Additional filters", { exact: true }).click()
  await shell.page.getByLabel("Date from", { exact: true }).fill("2026-06-10")
  await shell.page.getByLabel("Date to", { exact: true }).fill("2026-06-10")
  await shell.page.getByLabel("Minimum amount", { exact: true }).fill("12.34")
  await shell.page.getByLabel("Maximum amount", { exact: true }).fill("12.34")
  await shell.page.getByLabel("Filter category", { exact: true }).fill("EQUIPMENT")
  await shell.page.getByLabel("Filter transaction type", { exact: true }).selectOption("expense")
  await shell.page.getByLabel("Filter account", { exact: true }).selectOption(account)
  await shell.page.getByLabel("Filter regularity", { exact: true }).selectOption("irregular")
  const results = shell.page.getByRole("region", { name: "Transaction results", exact: true })
  await expect(results.getByRole("row")).toHaveCount(2)
  await expect(results.getByTestId(`transaction-row-${imported[0].id}`)).toContainText("-$12.34")
  await shell.page.getByRole("button", { name: "Remove Maximum amount filter", exact: true }).click()
  await expect(results.getByRole("row")).toHaveCount(3)
  await shell.page.getByLabel("Minimum amount", { exact: true }).fill("12.345")
  await expect(shell.page.getByRole("alert")).toContainText("at most two decimal places")
  await expect(results.getByRole("row")).toHaveCount(0)
  await shell.page.getByRole("button", { name: "Clear all", exact: true }).click()
  await expect(results.getByRole("row")).toHaveCount(6)
  await shell.page.getByLabel("Search transactions", { exact: true }).fill("no fictional record matches this")
  await expect(results).toContainText("No transactions match these filters.")
  await results.getByRole("button", { name: "Clear all filters", exact: true }).click()
  await expect(results.getByRole("row")).toHaveCount(6)
})

test("legacy pending alias and route/filter refresh preserve transaction-keyed drafts", async ({ shell }) => {
  const imported = await importer(shell)([
    { description: "Fictional pending review" }, { description: "Fictional completed review" },
  ])
  await update(shell, imported[1], { category: "Home" })
  await open(shell, imported[0], "#transaction-review")
  await expect(shell.page.getByRole("checkbox", { name: "Pending only", exact: true })).toBeChecked()
  await expect(shell.page.getByTestId(`transaction-row-${imported[1].id}`)).toHaveCount(0)
  await editor(shell.page).getByRole("textbox", { name: "Category", exact: true }).fill("Draft only category")
  await shell.page.getByLabel("Search transactions", { exact: true }).fill("not in the results")
  await expect(shell.page.getByText(/selected transaction is outside the current filters/)).toBeVisible()
  await shell.page.getByRole("button", { name: "Refresh transactions", exact: true }).click()
  await expect(editor(shell.page).getByRole("textbox", { name: "Category", exact: true })).toHaveValue("Draft only category")
  await shell.page.getByRole("link", { name: "Rules", exact: true }).click()
  await shell.page.getByRole("link", { name: "Transactions", exact: true }).click()
  await expect(editor(shell.page).getByRole("textbox", { name: "Category", exact: true })).toHaveValue("Draft only category")
  await shell.page.getByRole("button", { name: "Clear all", exact: true }).click()
  await select(shell.page, imported[1])
  await editor(shell.page).getByRole("textbox", { name: "Group", exact: true }).fill("Unrelated retained draft")
  await select(shell.page, imported[0])
  await expect(editor(shell.page).getByRole("textbox", { name: "Category", exact: true })).toHaveValue("Draft only category")
  expect((await rows(shell))[0].category).toBe("Uncategorized")
})

test("cross-tab CAS conflict compares saved fields and requires explicit draft rebase", async ({ shell }) => {
  const [row] = await importer(shell)([{ description: "Fictional cross-tab edit" }])
  await open(shell, row)
  await editor(shell.page).getByRole("textbox", { name: "Category", exact: true }).fill("My fictional draft")
  const other = await shell.page.context().newPage()
  await other.goto(`${shell.productionUrl}/#transactions`)
  await select(other, row)
  await editor(other).getByRole("textbox", { name: "Category", exact: true }).fill("Other tab saved")
  await saved(other)
  await save(shell.page).click()
  await expect(status(shell.page)).toContainText("changed in another tab")
  await expect(save(shell.page)).toBeDisabled()
  await editor(shell.page).getByRole("button", { name: "Reload saved values", exact: true }).click()
  const comparison = editor(shell.page).getByRole("region", { name: "Saved values comparison", exact: true })
  await expect(comparison).toContainText("Other tab saved")
  await expect(comparison).toContainText("My fictional draft")
  await expect(save(shell.page)).toBeDisabled()
  await comparison.getByRole("button", { name: "Keep draft and rebase", exact: true }).click()
  await saved(shell.page)
  expect((await rows(shell))[0].category).toBe("My fictional draft")
  await other.close()
})

test("delayed double save survives route unmount and keeps newer and unrelated drafts", async ({ shell }) => {
  const imported = await importer(shell)([
    { description: "Fictional delayed review" }, { description: "Fictional unrelated review" },
  ])
  await open(shell, imported[1])
  await editor(shell.page).getByRole("textbox", { name: "Group", exact: true }).fill("Unrelated draft")
  await select(shell.page, imported[0])
  await editor(shell.page).getByRole("textbox", { name: "Category", exact: true }).fill("Submitted category")
  const reached = gate(), held = gate(), delivered = gate()
  let writes = 0
  await shell.page.route("**/api/update", async (route) => {
    writes += 1
    reached.release()
    await held.promise
    const response = await route.fetch()
    await route.fulfill({ response })
    delivered.release()
  })
  await save(shell.page).evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
  await reached.promise
  await editor(shell.page).getByRole("textbox", { name: "Category", exact: true }).fill("Newer unsaved category")
  await shell.page.getByRole("link", { name: "Rules", exact: true }).click()
  await shell.page.getByRole("link", { name: "Transactions", exact: true }).click()
  await expect(save(shell.page)).toBeDisabled()
  await expect(editor(shell.page).getByRole("textbox", { name: "Category", exact: true })).toHaveValue("Newer unsaved category")
  expect(writes).toBe(1)
  held.release()
  await delivered.promise
  await expect(status(shell.page)).toContainText("Transaction saved.")
  await expect(save(shell.page)).toBeEnabled()
  expect((await rows(shell))[0].category).toBe("Submitted category")
  await expect(editor(shell.page).getByRole("textbox", { name: "Category", exact: true })).toHaveValue("Newer unsaved category")
  await select(shell.page, imported[1])
  await expect(editor(shell.page).getByRole("textbox", { name: "Group", exact: true })).toHaveValue("Unrelated draft")
  expect((await rows(shell))[1].group_name).toBe("")
  expect(writes).toBe(1)
})

test("lost transaction reply remains locked through failed, missing and unchanged reads, then releases from current changed snapshot without replay", async ({ shell }) => {
  const [row] = await importer(shell)([{ description: "Fictional lost-reply transaction" }])
  await open(shell, row)
  await editor(shell.page).getByRole("textbox", { name: "Category", exact: true }).fill("Submitted changed category")
  let writes = 0
  await shell.page.route("**/api/update", async (route) => {
    writes += 1
    await route.fetch()
    await route.abort("failed")
  })
  await save(shell.page).click()
  await expect(status(shell.page)).toContainText("Write outcome uncertain")
  let mode: "failed" | "missing" | "unchanged" | "current" = "failed"
  await shell.page.route("**/api/transactions", async (route) => {
    if (mode === "failed") await route.fulfill({ status: 503, json: { error: "Fictional read unavailable" } })
    else if (mode === "missing") await route.fulfill({ json: [] })
    else if (mode === "unchanged") await route.fulfill({ json: [row] })
    else await route.continue()
  })
  const reload = editor(shell.page).getByRole("button", { name: "Reload saved state", exact: true })
  for (const [next, message] of [
    ["failed", "Could not reload saved state"],
    ["missing", "Transaction missing from saved state"],
    ["unchanged", "Current saved values do not establish the submitted change"],
  ] as const) {
    mode = next
    await reload.click()
    await expect(status(shell.page)).toContainText(message)
    await expect(save(shell.page)).toBeDisabled()
    expect(writes).toBe(1)
  }
  mode = "current"
  await reload.click()
  await expect(status(shell.page)).toContainText("does not establish which request")
  await expect(save(shell.page)).toBeEnabled()
  expect((await rows(shell))[0]).toMatchObject({ category: "Submitted changed category", amount_cents: -1234 })
  expect(writes).toBe(1)
})

test("identity-only, category, always-review and remembered merchant are explicit separate scope choices", async ({ shell }) => {
  const add = importer(shell)
  const [row] = await add([{ description: "Fictional reusable description" }], account, "Fictional institution")
  const merchant = await post(shell, "/api/merchants", { name: "Fictional reusable identity", country: "CA" }) as { id: string }
  await open(shell, row)
  await editor(shell.page).getByText("Use this decision again · optional", { exact: true }).click()
  await editor(shell.page).getByLabel("Merchant identity", { exact: true }).selectOption(merchant.id)
  await expect(editor(shell.page).getByLabel("Include this category in the rule", { exact: true })).not.toBeChecked()
  const payloads: Record<string, unknown>[] = []
  shell.page.on("request", (request) => {
    if (request.url().endsWith("/api/merchant-rules") && request.method() === "POST")
      payloads.push(request.postDataJSON() as Record<string, unknown>)
  })
  const ruleStatus = editor(shell.page).getByRole("status", { name: "Rule save status", exact: true })
  const saveRule = async (name: string) => {
    await editor(shell.page).getByRole("button", { name, exact: true }).click()
    await expect(ruleStatus).toContainText("Reusable rule saved.")
  }
  await saveRule("Save exact-description rule")
  expect(payloads.at(-1)).toMatchObject({
    scope: "exact_description", category: "", account, always_review: false, remember_for_merchant: false,
  })
  await add([{ description: row.description }])
  expect((await rows(shell)).at(-1)).toMatchObject({ category: "Uncategorized", merchant_name: "Fictional reusable identity" })
  await editor(shell.page).getByLabel("Category", { exact: true }).fill("Fictional reusable category")
  await editor(shell.page).getByLabel("Include this category in the rule", { exact: true }).check()
  await saveRule("Save exact-description rule")
  expect(payloads.at(-1)).toMatchObject({ scope: "exact_description", category: "Fictional reusable category" })
  expect((await rows(shell))[0].category).toBe("Uncategorized")
  await add([{ description: row.description }])
  expect((await rows(shell)).at(-1)?.category).toBe("Fictional reusable category")
  await editor(shell.page).getByLabel("Always review", { exact: true }).check()
  await saveRule("Save exact-description rule")
  expect(payloads.at(-1)).toMatchObject({ category: "", always_review: true })
  await add([{ description: row.description }])
  expect((await rows(shell)).at(-1)).toMatchObject({ category: "Uncategorized", classification_status: "review" })
  await editor(shell.page).getByLabel("Always review", { exact: true }).uncheck()
  await editor(shell.page).getByLabel("Remember for merchant", { exact: true }).check()
  await editor(shell.page).getByLabel("All accounts", { exact: true }).check()
  await editor(shell.page).getByLabel("Institution scope", { exact: true }).fill("Fictional institution")
  await saveRule("Save merchant rule")
  expect(payloads.at(-1)).toMatchObject({
    scope: "merchant", category: "Fictional reusable category",
    account: "", institution: "Fictional institution", remember_for_merchant: true,
    merchant: { source: "user", id: merchant.id },
  })
  await add([{ description: row.description }], "Fictional second account", "Fictional institution")
  expect((await rows(shell)).at(-1)?.category).toBe("Fictional reusable category")
  // A separately established identity may inherit the merchant default; a
  // matching display name alone would not establish this identity.
  await post(shell, "/api/merchant-rules", {
    scope: "exact_description", value: "Fictional other confirmed alias",
    category: "", merchant: { source: "user", id: merchant.id },
    account: "", institution: "Fictional institution",
  })
  await add([{ description: "Fictional other confirmed alias" }], "Fictional second account", "Fictional institution")
  expect((await rows(shell)).at(-1)?.category).toBe("Fictional reusable category")
  await add([{ description: row.description }], "Fictional outside scope", "Fictional other institution")
  expect((await rows(shell)).at(-1)?.category).toBe("Uncategorized")
})

test("uncertain reusable rule stays locked because resolution cannot prove exact rule scope", async ({ shell }) => {
  const [row] = await importer(shell)([{ description: "Fictional uncertain reusable rule" }])
  await open(shell, row)
  await editor(shell.page).getByLabel("Category", { exact: true }).fill("Fictional explicit category")
  await editor(shell.page).getByText("Use this decision again · optional", { exact: true }).click()
  await editor(shell.page).getByLabel("Include this category in the rule", { exact: true }).check()
  let writes = 0
  await shell.page.route("**/api/merchant-rules", async (route) => {
    writes += 1
    await route.fetch()
    await route.abort("failed")
  })
  await editor(shell.page).getByRole("button", { name: "Save exact-description rule", exact: true }).click()
  await expect(shell.page.getByText("Merchant knowledge write unresolved", { exact: true })).toBeVisible()
  await shell.page.getByRole("button", { name: "Reload saved state", exact: true }).click()
  await expect(shell.page.getByText(/Existing reads do not prove the exact saved rule and scope/).first()).toBeVisible()
  await expect(save(shell.page)).toBeDisabled()
  await shell.page.getByRole("link", { name: "Rules", exact: true }).click()
  await shell.page.getByRole("link", { name: "Transactions", exact: true }).click()
  await expect(save(shell.page)).toBeDisabled()
  expect(writes).toBe(1)
  const resolution = await shell.api.get(`${shell.productionUrl}/api/merchant-rules/resolve?description=${encodeURIComponent(row.description)}&account=${encodeURIComponent(account)}&institution=`)
  expect(await resolution.json()).toMatchObject({ category: "Fictional explicit category" })
})

test("uncertain merchant creation requires an explicit current candidate instead of replay or name-based proof", async ({ shell }) => {
  const [row] = await importer(shell)([{ description: "Fictional uncertain merchant" }])
  // Names are not unique: deliberately create an existing same-name identity.
  await post(shell, "/api/merchants", { name: "Fictional duplicate name", country: "CA" })
  await open(shell, row)
  await editor(shell.page).getByText("Use this decision again · optional", { exact: true }).click()
  await editor(shell.page).getByText("Create a user merchant", { exact: true }).click()
  await editor(shell.page).getByLabel("New merchant name", { exact: true }).fill("Fictional duplicate name")
  await editor(shell.page).getByLabel("Merchant country", { exact: true }).selectOption("CA")
  let writes = 0
  await shell.page.route("**/api/merchants", async (route) => {
    writes += 1
    await route.fetch()
    await route.abort("failed")
  })
  await editor(shell.page).getByRole("button", { name: "Create merchant", exact: true }).click()
  await expect(shell.page.getByText("Merchant knowledge write unresolved", { exact: true })).toBeVisible()
  await shell.page.getByRole("button", { name: "Reload saved state", exact: true }).click()
  const candidates = shell.page.getByRole("button", { name: /^Use existing merchant: Fictional duplicate name/ })
  await expect(candidates).toHaveCount(2)
  await expect(save(shell.page)).toBeDisabled()
  await candidates.first().click()
  await expect(save(shell.page)).toBeEnabled()
  await expect(editor(shell.page).getByRole("status", { name: "Rule save status" })).toContainText("original creation outcome is not proven")
  expect(writes).toBe(1)
  expect((await rows(shell))[0].category).toBe("Uncategorized")
})

test("original row disclosure preserves multiline extra cells and mapping, not editable review fields", async ({ shell }) => {
  const description = "Fictional multiline\noriginal description"
  const notes = "Fictional note, with comma\nand a second line"
  const [row] = await importer(shell)([{ description, amount: "-0.29", notes, reference: "FICTIONAL-RAW-001" }])
  await open(shell, row)
  const evidence = editor(shell.page).getByRole("region", { name: "Imported transaction evidence", exact: true })
  await evidence.locator("summary").filter({ hasText: /Original source|Original row/i }).click()
  await expect(evidence.getByText(notes, { exact: true })).toBeVisible()
  await expect(evidence.getByText("FICTIONAL-RAW-001", { exact: true })).toBeVisible()
  await expect(evidence).toContainText("Extra notes")
  await expect(evidence).toContainText("Original description")
  await expect(evidence).toContainText("Signed amount")
  await expect(evidence).toContainText("%Y-%m-%d")
  await editor(shell.page).getByLabel("Category", { exact: true }).fill("Derived fictional edit")
  await saved(shell.page)
  expect((await rows(shell))[0]).toMatchObject({ description, amount_cents: -29 })
  await expect(evidence.getByText(notes, { exact: true })).toBeVisible()
})

test("late original-row evidence cannot populate a different selected transaction", async ({ shell }) => {
  const imported = await importer(shell)([
    { description: "Fictional evidence A", notes: "FICTIONAL A ONLY" },
    { description: "Fictional evidence B", notes: "FICTIONAL B ONLY" },
  ])
  const reached = gate(), held = gate(), delivered = gate()
  await shell.page.route("**/api/transactions/source?**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("id") !== String(imported[0].id)) {
      await route.continue()
      return
    }
    const response = await route.fetch()
    reached.release()
    await held.promise
    try { await route.fulfill({ response }) } finally { delivered.release() }
  })
  const firstResponse = shell.page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === "/api/transactions/source" && url.searchParams.get("id") === String(imported[0].id)
  })
  await open(shell, imported[0])
  const evidence = () => editor(shell.page).getByRole("region", { name: "Imported transaction evidence", exact: true })
  await evidence().locator("summary").filter({ hasText: /Original source|Original row/i }).click()
  await reached.promise
  await select(shell.page, imported[1])
  await evidence().locator("summary").filter({ hasText: /Original source|Original row/i }).click()
  await expect(evidence().getByText("FICTIONAL B ONLY", { exact: true })).toBeVisible()
  held.release()
  await delivered.promise
  await (await firstResponse).finished()
  await renderCheckpoint(shell.page)
  await expect(evidence().getByText("FICTIONAL A ONLY", { exact: true })).toHaveCount(0)
  await expect(evidence().getByText("FICTIONAL B ONLY", { exact: true })).toBeVisible()
})
