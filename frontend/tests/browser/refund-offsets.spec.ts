import type { APIRequestContext, Page } from "@playwright/test"
import { test, expect } from "./fixtures"
import { parseTransactions, type Transaction } from "../../src/lib/api/ledger"

type Workspace = { api: APIRequestContext; page: Page; productionUrl: string }
const account = "Fictional refund card"
const editor = (page: Page) => page.getByRole("region", { name: "Transaction editor", exact: true })

async function importRows(shell: Workspace, rows: { date: string; description: string; amount: string }[]) {
  const source = [
    "Date,Description,Amount",
    ...rows.map((row) => `${row.date},${row.description},${row.amount}`),
  ].join("\n")
  const previewResponse = await shell.api.post(`${shell.productionUrl}/api/preview`, {
    headers: { Origin: shell.productionUrl },
    data: {
      source, account,
      mapping: { date: "Date", description: "Description", amount: "Amount", date_format: "%Y-%m-%d", expense_positive: false },
    },
  })
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true)
  const preview = await previewResponse.json() as { token: string; rows: unknown[] }
  const commitResponse = await shell.api.post(`${shell.productionUrl}/api/commit`, {
    headers: { Origin: shell.productionUrl },
    data: { token: preview.token, selected: preview.rows.map((_, index) => index) },
  })
  expect(commitResponse.ok(), await commitResponse.text()).toBe(true)
}

async function transactions(shell: Workspace): Promise<Transaction[]> {
  const response = await shell.api.get(`${shell.productionUrl}/api/transactions`)
  expect(response.ok()).toBe(true)
  return parseTransactions(await response.json()).sort((a, b) => a.id - b.id)
}

async function classify(page: Page, row: Transaction, kind: "expense" | "income", category?: string, irregular = false) {
  await page.getByTestId(`transaction-row-${row.id}`).getByRole("button", { name: row.description, exact: true }).click()
  await expect(editor(page)).toHaveAttribute("data-transaction-id", String(row.id))
  await editor(page).getByRole("combobox", { name: "Transaction type", exact: true }).selectOption(kind)
  if (category) await editor(page).getByRole("textbox", { name: "Category", exact: true }).fill(category)
  if (irregular) await editor(page).getByRole("checkbox", { name: "Irregular expense", exact: true }).check()
  await editor(page).getByRole("button", { name: "Save transaction", exact: true }).click()
  await expect(editor(page).getByRole("status", { name: "Transaction save status" })).toContainText("Transaction saved.")
}

async function setMonth(page: Page, month: string) {
  await page.goto(`${page.url().split("/#")[0]}/#overview`)
  await page.getByLabel("Month", { exact: true }).fill(month)
  await page.getByRole("button", { name: "Regular only", exact: true }).click()
}

test("explicit positive Expense offsets the posted month, preserves signed source amounts, and does not infer a refund from sign alone", async ({ shell }) => {
  await importRows(shell, [
    { date: "2026-01-03", description: "Fictional full-price meal", amount: "-1.00" },
    { date: "2026-01-04", description: "Fictional full meal refund", amount: "1.00" },
    { date: "2026-01-05", description: "Fictional partial-price meal", amount: "-1.00" },
    { date: "2026-01-06", description: "Fictional partial meal refund", amount: "0.40" },
    { date: "2026-01-07", description: "Fictional delayed meal refund", amount: "0.25" },
    { date: "2026-01-08", description: "Fictional positive deposit", amount: "0.30" },
  ])
  const imported = await transactions(shell)
  const byDescription = (description: string) => {
    const row = imported.find((item) => item.description === description)
    if (!row) throw new Error(`Missing fictional transaction ${description}`)
    return row
  }
  await shell.page.goto(`${shell.productionUrl}/#transactions`)
  await classify(shell.page, byDescription("Fictional full-price meal"), "expense", "Dining")
  await classify(shell.page, byDescription("Fictional full meal refund"), "expense", "Dining")
  await classify(shell.page, byDescription("Fictional partial-price meal"), "expense", "Dining")
  await classify(shell.page, byDescription("Fictional partial meal refund"), "expense", "Dining")
  await classify(shell.page, byDescription("Fictional delayed meal refund"), "expense", "Dining", true)

  expect((await transactions(shell)).find((row) => row.description === "Fictional positive deposit")?.kind).toBe("income")
  await setMonth(shell.page, "2026-01")
  await expect(shell.page.getByTestId("overview-total")).toHaveText("$0.60")
  await shell.page.getByRole("button", { name: "All spending", exact: true }).click()
  await expect(shell.page.getByTestId("overview-total")).toHaveText("$0.35")

  await importRows(shell, [
    { date: "2026-02-02", description: "Fictional February meal", amount: "-1.00" },
    { date: "2026-02-20", description: "Fictional February delayed refund", amount: "0.25" },
  ])
  const february = await transactions(shell)
  await shell.page.goto(`${shell.productionUrl}/#transactions`)
  for (const description of ["Fictional February meal", "Fictional February delayed refund"]) {
    const row = february.find((item) => item.description === description)
    if (!row) throw new Error(`Missing fictional transaction ${description}`)
    await classify(shell.page, row, "expense", "Dining")
  }

  await setMonth(shell.page, "2026-01")
  await expect(shell.page.getByTestId("overview-total")).toHaveText("$0.60")
  await setMonth(shell.page, "2026-02")
  await expect(shell.page.getByTestId("overview-total")).toHaveText("$0.75")

  const saved = await transactions(shell)
  expect(saved.map(({ description, amount_cents, kind, category }) => ({ description, amount_cents, kind, category }))).toEqual([
    { description: "Fictional full-price meal", amount_cents: -100, kind: "expense", category: "Dining" },
    { description: "Fictional full meal refund", amount_cents: 100, kind: "expense", category: "Dining" },
    { description: "Fictional partial-price meal", amount_cents: -100, kind: "expense", category: "Dining" },
    { description: "Fictional partial meal refund", amount_cents: 40, kind: "expense", category: "Dining" },
    { description: "Fictional delayed meal refund", amount_cents: 25, kind: "expense", category: "Dining" },
    { description: "Fictional positive deposit", amount_cents: 30, kind: "income", category: "Uncategorized" },
    { description: "Fictional February meal", amount_cents: -100, kind: "expense", category: "Dining" },
    { description: "Fictional February delayed refund", amount_cents: 25, kind: "expense", category: "Dining" },
  ])
  expect(saved.find((row) => row.description === "Fictional delayed meal refund")?.irregular).toBe(true)
})
