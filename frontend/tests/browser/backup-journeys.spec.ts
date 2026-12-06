import { readFile } from "node:fs/promises"
import type { Page, TestInfo } from "@playwright/test"
import { test, expect } from "./fixtures"
import {
  dashboard, getJson, operationId, savedTransactions, saveBudget, seedPlanningRows,
  type BudgetSnapshot, type PlanningWorkspace,
} from "./planning-helpers"

type RestoreStatus = {
  status: string
  receipt: {
    operation_id: string
    workspace_id: string
    recovery_backup_available: boolean
    manifest: { sha256: string; table_counts: Record<string, number> }
  }
}

async function downloadBackup(page: Page, url: string, info: TestInfo) {
  await page.goto(`${url}/#backup`)
  await expect(page.getByText(/Backups contain unencrypted financial records/)).toBeVisible()
  await expect(page.getByText(/optional merchant-label workspace and prepared CSV are separate/)).toBeVisible()
  await expect(page.getByText(/Back up and restore that workspace together with its unchanged prepared CSV\./)).toBeVisible()
  await page.getByRole("button", { name: "Create backup", exact: true }).press("Enter")
  const link = page.getByRole("link", { name: "Download verified backup", exact: true })
  await expect(link).toBeVisible()
  const downloading = page.waitForEvent("download")
  await link.press("Enter")
  const download = await downloading
  expect(download.suggestedFilename()).toBe("money-backup.money-backup")
  const path = info.outputPath("fictional-ledger.money-backup")
  await download.saveAs(path)
  expect((await readFile(path)).subarray(0, 2).toString()).toBe("PK")
  return path
}

async function previewBackup(page: Page, path: string) {
  await page.getByLabel("Local backup package", { exact: true }).setInputFiles(path)
  await expect(page.getByRole("heading", { name: "Validated restore preview", exact: true })).toBeVisible()
  await expect(page.getByText(/verified recovery copy of the current workspace is required/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Replace workspace with this backup", exact: true })).toBeDisabled()
}

async function confirmRestore(page: Page) {
  await page.getByRole("checkbox", {
    name: "I understand this replaces the current ledger and discards unsaved drafts after verification.",
    exact: true,
  }).check()
  const replace = page.getByRole("button", { name: "Replace workspace with this backup", exact: true })
  await expect(replace).toBeEnabled()
  await replace.press("Enter")
}

async function captureSources(shell: PlanningWorkspace) {
  const transactions = await savedTransactions(shell)
  return Promise.all(transactions.map(row => getJson(shell, `/api/transactions/source?id=${row.id}`)))
}

test("browser backup download, cancel and explicit restore preserve evidence and reload all previously loaded financial providers", async ({ shell }, info) => {
  const [original] = await seedPlanningRows(shell, [
    { date: "2026-11-01", description: "Fictional browser backup original", amount: "-1.23", category: "Dining" },
  ])
  await saveBudget(shell, "2027-01", 0, { Dining: 1000 })
  const before = await savedTransactions(shell)
  const sources = await captureSources(shell)
  const oldWorkspace = await getJson<{ workspace_id: string }>(shell, "/api/workspace")
  await shell.page.goto(`${shell.productionUrl}/#budgets`)
  await shell.page.getByLabel("Budget month", { exact: true }).fill("2027-01")
  await expect(shell.page.getByLabel("Dining (CAD, optional)", { exact: true })).toHaveValue("10.00")
  await shell.page.getByLabel("Dining (CAD, optional)", { exact: true }).fill("999")
  const packagePath = await downloadBackup(shell.page, shell.productionUrl, info)
  const [later] = await seedPlanningRows(shell, [
    { date: "2026-11-02", description: "Fictional browser backup later expense", amount: "-4.56", category: "Other" },
  ])
  await saveBudget(shell, "2027-01", 1, { Dining: 2000 })
  await shell.page.goto(`${shell.productionUrl}/#overview`)
  await shell.page.getByLabel("Month", { exact: true }).fill("2026-11")
  await expect(shell.page.getByTestId("overview-total")).toHaveText("$5.79")
  await shell.page.goto(`${shell.productionUrl}/#transactions?transaction_id=${later.id}`)
  await expect(shell.page.getByRole("region", { name: "Transaction editor", exact: true }))
    .toHaveAttribute("data-transaction-id", String(later.id))
  await shell.page.goto(`${shell.productionUrl}/#backup`)
  const mutated = await savedTransactions(shell)
  await previewBackup(shell.page, packagePath)
  expect(await savedTransactions(shell)).toEqual(mutated)
  await shell.page.getByRole("button", { name: "Cancel restore", exact: true }).press("Enter")
  await expect(shell.page.getByRole("heading", { name: "Validated restore preview", exact: true })).toHaveCount(0)
  expect(await savedTransactions(shell)).toEqual(mutated)
  expect((await getJson<{ workspace_id: string }>(shell, "/api/workspace")).workspace_id).toBe(oldWorkspace.workspace_id)
  await previewBackup(shell.page, packagePath)
  await shell.page.evaluate(() => { document.documentElement.dataset.fictionalBeforeRestore = "present" })
  const activation = shell.page.waitForResponse(response =>
    new URL(response.url()).pathname === "/api/restore" && response.request().method() === "POST")
  await confirmRestore(shell.page)
  const activated = await activation
  expect(activated.ok()).toBe(true)
  const operation = (activated.request().postDataJSON() as { operation_id: string }).operation_id
  const receipt = await getJson<RestoreStatus>(shell, `/api/restore/status?operation_id=${operation}`)
  expect(receipt.receipt.operation_id).toBe(operation)
  expect(receipt).toMatchObject({ status: "saved", receipt: { recovery_backup_available: true } })
  expect(receipt.receipt.workspace_id).not.toBe(oldWorkspace.workspace_id)
  await expect(shell.page.locator("html")).not.toHaveAttribute("data-fictional-before-restore", "present")
  await expect(shell.page.getByRole("button", { name: "Create backup", exact: true })).toBeEnabled()
  expect(await savedTransactions(shell)).toEqual(before)
  expect(await captureSources(shell)).toEqual(sources)
  expect(await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01"))
    .toMatchObject({ revision: 1, category_targets: { Dining: 1000 } })
  await shell.page.goto(`${shell.productionUrl}/#budgets`)
  await shell.page.getByLabel("Budget month", { exact: true }).fill("2027-01")
  await expect(shell.page.getByLabel("Dining (CAD, optional)", { exact: true })).toHaveValue("10.00")
  await shell.page.goto(`${shell.productionUrl}/#overview`)
  await shell.page.getByLabel("Month", { exact: true }).fill("2026-11")
  await expect(shell.page.getByTestId("overview-total")).toHaveText("$1.23")
  await shell.page.goto(`${shell.productionUrl}/#transactions?transaction_id=${original.id}`)
  await expect(shell.page.getByRole("region", { name: "Transaction editor", exact: true }))
    .toHaveAttribute("data-transaction-id", String(original.id))
  await expect(shell.page.getByTestId(`transaction-row-${later.id}`)).toHaveCount(0)
  const oldWrite = await shell.api.post(`${shell.productionUrl}/api/budgets`, {
    headers: { Origin: shell.productionUrl, "X-Money-Workspace": oldWorkspace.workspace_id },
    data: { month: "2027-01", expected_revision: 1, operation_id: operationId(), planned_income_cents: null, category_targets: { Dining: 9999 } },
  })
  expect(oldWrite.status()).toBe(409)
  expect((await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01")).category_targets.Dining).toBe(1000)
})

test("lost browser restore acknowledgment globally blocks actions and verifies the exact owner receipt without a second activation", async ({ shell }, info) => {
  await seedPlanningRows(shell, [
    { date: "2026-11-01", description: "Fictional lost-reply backed-up expense", amount: "-1.23", category: "Dining" },
  ])
  const before = await savedTransactions(shell)
  const sources = await captureSources(shell)
  const packagePath = await downloadBackup(shell.page, shell.productionUrl, info)
  await seedPlanningRows(shell, [
    { date: "2026-11-02", description: "Fictional lost-reply later expense", amount: "-4.56", category: "Other" },
  ])
  await previewBackup(shell.page, packagePath)
  let activations = 0
  let submittedOperation = ""
  let actualReceipt: RestoreStatus | undefined
  await shell.page.route("**/api/restore", async route => {
    activations += 1
    submittedOperation = (route.request().postDataJSON() as { operation_id: string }).operation_id
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    actualReceipt = await response.json() as RestoreStatus
    await route.abort("failed")
  })
  await confirmRestore(shell.page)
  const guard = shell.page.getByRole("alertdialog", { name: "Workspace restore needs verification", exact: true })
  await expect(guard).toBeVisible()
  expect(activations).toBe(1)
  expect(submittedOperation).toMatch(/^[a-f0-9]{32}$/)
  expect(actualReceipt).toMatchObject({
    status: "saved", receipt: { operation_id: submittedOperation, recovery_backup_available: true },
  })
  await expect(guard).toContainText(`Restore operation: ${submittedOperation}`)
  const create = shell.page.getByRole("button", { name: "Create backup", exact: true })
  expect(await create.evaluate(element => element.closest("[inert]") !== null)).toBe(true)
  await create.evaluate(element => (element as HTMLElement).focus())
  await expect(create).not.toBeFocused()
  await shell.page.evaluate(() => { window.location.hash = "#overview" })
  await expect(guard).toBeVisible()
  const refresh = shell.page.getByRole("button", { name: "Refresh report", exact: true })
  expect(await refresh.evaluate(element => element.closest("[inert]") !== null)).toBe(true)
  await refresh.evaluate(element => (element as HTMLElement).focus())
  await expect(refresh).not.toBeFocused()
  expect(await savedTransactions(shell)).toEqual(before)
  await shell.page.route("**/api/restore/status?**", route => route.fulfill({
    status: 503, contentType: "application/json", body: '{"error":"fictional owner receipt unavailable"}',
  }))
  await guard.getByRole("button", { name: "Check restore status", exact: true }).press("Enter")
  await expect(guard).toContainText("The owner has not verified completion or safe refusal")
  expect(activations).toBe(1)
  await shell.page.unroute("**/api/restore/status?**")
  await shell.page.evaluate(() => { document.documentElement.dataset.fictionalBeforeRestore = "present" })
  await guard.getByRole("button", { name: "Check restore status", exact: true }).press("Enter")
  await expect(guard).toHaveCount(0)
  await expect(shell.page.locator("html")).not.toHaveAttribute("data-fictional-before-restore", "present")
  await shell.page.getByLabel("Month", { exact: true }).fill("2026-11")
  await expect(shell.page.getByTestId("overview-total")).toHaveText("$1.23")
  expect(activations).toBe(1)
  expect(await getJson(shell, `/api/restore/status?operation_id=${submittedOperation}`)).toEqual(actualReceipt)
  expect(await captureSources(shell)).toEqual(sources)
  expect((await dashboard(shell, "2026-11")).total_cents).toBe(123)
})
