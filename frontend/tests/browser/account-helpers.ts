import { randomBytes } from "node:crypto"
import { expect, type APIRequestContext, type Page } from "@playwright/test"

export type Account = { id: number; name: string }
export const statement = "Date,Description,Amount\n2026-01-01,Fictional account purchase,-3.25"

export async function savedAccounts(api: APIRequestContext, url: string): Promise<Account[]> {
  const response = await api.get(`${url}/api/accounts`)
  expect(response.ok()).toBe(true)
  return (await response.json() as { accounts: Account[] }).accounts
}

export async function seedAccount(api: APIRequestContext, url: string, name: string): Promise<Account> {
  const response = await api.post(`${url}/api/accounts`, {
    headers: { Origin: url },
    data: { name, operation_id: randomBytes(16).toString("hex") },
  })
  expect(response.ok()).toBe(true)
  return (await response.json() as { account: Account }).account
}

export async function openImports(page: Page, url: string) {
  await page.goto(`${url}/#imports`)
  await expect(page.getByRole("heading", { name: "File and account", exact: true })).toBeVisible()
}

export async function beginAccount(page: Page, name: string) {
  await page.getByRole("button", { name: "Create new account", exact: true }).click()
  await page.getByLabel("New account name", { exact: true }).fill(name)
}

export async function createAccount(page: Page, name: string) {
  await beginAccount(page, name)
  await page.getByRole("button", { name: "Create account", exact: true }).click()
  await expect(page.getByLabel("Account", { exact: true }).locator("option:checked")).toHaveText(name)
}

export async function selectOrCreateAccount(page: Page, name: string) {
  const select = page.getByLabel("Account", { exact: true })
  await expect(select).toBeEnabled()
  await expect.poll(async () => await select.locator("option").count() > 1 ||
    await page.getByText(/No accounts yet/).isVisible()).toBe(true)
  const existing = select.getByRole("option", { name, exact: true })
  if (await existing.count()) await select.selectOption({ label: name })
  else await createAccount(page, name)
}

export async function uploadStatement(page: Page, source = statement) {
  await page.getByLabel("Statement file").setInputFiles({
    name: "fictional-account.csv", mimeType: "text/csv", buffer: Buffer.from(source),
  })
}

export async function loadAccountPreview(page: Page) {
  await uploadStatement(page)
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Mapping", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Preview", exact: true })).toBeVisible()
}

export function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
