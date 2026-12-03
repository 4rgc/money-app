import { randomBytes } from "node:crypto"
import { expect, type Locator, type Page } from "@playwright/test"
import { paypalCsv, type PayPalCsvRow } from "./paypal-fixtures"
import type { Shell } from "./fixtures"

export const key = () => randomBytes(16).toString("hex")
export type World = { paypal: { id: number; name: string }; card: { id: number; name: string } }

async function post<T>(shell: Shell, path: string, data: unknown): Promise<T> {
  const response = await shell.api.post(`${shell.productionUrl}${path}`, { headers: { Origin: shell.productionUrl }, data })
  expect(response.ok(), `${path}: ${await response.text()}`).toBe(true)
  return response.json() as Promise<T>
}
export async function get<T>(shell: Shell, path: string): Promise<T> {
  const response = await shell.api.get(`${shell.productionUrl}${path}`)
  expect(response.ok(), `${path}: ${await response.text()}`).toBe(true)
  return response.json() as Promise<T>
}

export async function seedWorld(shell: Shell, options: { fee?: string; cardName?: string } = {}): Promise<World> {
  const paypal = (await post<{ account: World["paypal"] }>(shell, "/api/accounts", { name: "Fictional PayPal wallet", operation_id: key(), account_type: "paypal" })).account
  const card = (await post<{ account: World["card"] }>(shell, "/api/accounts", { name: options.cardName ?? "Fictional Amex", operation_id: key() })).account
  await shell.seedExchangeRates()
  await post(shell, "/api/accounts/conversion-rules", { account_id: card.id, rule_id: null, expected_revision: 0, operation_id: key(),
    effective_from: "2017-01-01", effective_to: null, billing_currency: "CAD", fee_percent: options.fee ?? "0", rounding: "half_up", enabled: true })
  return { paypal, card }
}

export async function addUsdCard(shell: Shell): Promise<{ id: number; name: string }> {
  const card = (await post<{ account: { id: number; name: string } }>(shell, "/api/accounts", { name: "Fictional USD card", operation_id: key() })).account
  await post(shell, "/api/accounts/conversion-rules", { account_id: card.id, rule_id: null, expected_revision: 0, operation_id: key(),
    effective_from: "2017-01-01", effective_to: null, billing_currency: "USD", fee_percent: "0", rounding: "half_up", enabled: true })
  return card
}
export async function importUsdCharges(shell: Shell, card: { id: number }, rows: readonly { date: string; description: string; amount: string }[]) {
  const source = ["Date,Description,Amount", ...rows.map(row => `${row.date},${row.description},${row.amount}`)].join("\n")
  const preview = await post<{ token: string; rows: unknown[] }>(shell, "/api/preview", { source, account_id: card.id,
    mapping: { date: "Date", description: "Description", amount: "Amount", date_format: "%Y-%m-%d", expense_positive: false, institution: "Fictional", currency: "USD" } })
  await post(shell, "/api/commit", { token: preview.token, selected: preview.rows.map((_, index) => index) })
}

export function purchaseRows(options: { name?: string; id?: string; amount?: string; date?: string; item?: string } = {}): PayPalCsvRow[] {
  const { name = "Fictional Harbor Cafe", id = "FICT-P1", amount = "10.00", date = "01/04/2017", item = "Fictional espresso beans" } = options
  return [
    { Date: date, Time: "10:00:00", TimeZone: "PST", Name: name, Type: "Express Checkout Payment", Status: "Completed", Currency: "USD",
      Amount: `-${amount}`, Fees: "0.00", Total: `-${amount}`, "Transaction ID": id, "Item Title": item },
    { Date: date, Time: "10:00:00", TimeZone: "PST", Name: name, Type: "General Card Deposit", Status: "Completed", Currency: "USD",
      Amount: amount, Fees: "0.00", Total: amount, "Transaction ID": `${id}-funds`, "Item Title": item },
  ]
}

export async function importPayPal(shell: Shell, world: World, rows: readonly PayPalCsvRow[]) {
  const preview = await post<{ token: string; groups: unknown[] }>(shell, "/api/preview", {
    source: paypalCsv(rows), account_id: world.paypal.id, mapping: { adapter: "paypal", date_format: "%m/%d/%Y" } })
  await post(shell, "/api/commit", { token: preview.token, selected: preview.groups.map((_, index) => index) })
}

export async function importCharges(shell: Shell, world: World, rows: readonly { date: string; description: string; amount: string }[]) {
  const source = ["Date,Description,Amount", ...rows.map(row => `${row.date},${row.description},${row.amount}`)].join("\n")
  const preview = await post<{ token: string; rows: unknown[] }>(shell, "/api/preview", { source, account_id: world.card.id,
    mapping: { date: "Date", description: "Description", amount: "Amount", date_format: "%Y-%m-%d", expense_positive: false, institution: "Fictional" } })
  await post(shell, "/api/commit", { token: preview.token, selected: preview.rows.map((_, index) => index) })
}

export type Candidates = { snapshot_id: string; outcome: { status: string; reasons: string[] }; total: number
  items: { charge: { source_id: number | null; transaction_id: number | null; description: string }; qualifies: boolean }[] }
export async function onlyPurchase(shell: Shell, state = "all") {
  const list = await get<{ items: { group_id: string; event_key: string; conditions: string[]; matching_state: string; cad_amount_cents: number | null }[] }>(
    shell, `/api/paypal/native-purchases?state=${state}`)
  expect(list.items).toHaveLength(1)
  return list.items[0]
}
export async function candidatesFor(shell: Shell, purchase: { group_id: string; event_key: string }) {
  return get<Candidates>(shell, `/api/paypal/currency-candidates?group_id=${purchase.group_id}&event_key=${purchase.event_key}`)
}

export async function openMatching(page: Page, url: string, filter = "matching_needed") {
  await page.goto(`${url}/#review?paypal-purchases=${filter}`)
  await expect(page.getByRole("button", { name: "PayPal purchases", exact: true })).toHaveAttribute("aria-pressed", "true")
}
export async function reviewPurchase(page: Page, description: string) {
  await page.getByRole("button", { name: new RegExp(`^Review ${description}`) }).click()
  await expect(page.getByRole("heading", { name: `Match ${description}` })).toBeFocused()
  return page.getByRole("region", { name: "Ranked account charges", exact: true })
}
export async function chooseCharge(page: Page, text: RegExp) {
  await page.getByRole("button", { name: text }).click()
}
export async function previewAndConfirm(page: Page) {
  await page.getByRole("button", { name: "Preview what changes", exact: true }).click()
  await expect(page.getByRole("region", { name: "What changes if you confirm" })).toBeVisible()
  await page.getByRole("checkbox", { name: "I confirm this match as previewed above." }).check()
}
export async function expectNoPageOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
}
export async function expectTapTarget(locator: Locator) {
  const box = await locator.boundingBox()
  expect(box, "control must be rendered").not.toBeNull()
  expect(box!.height).toBeGreaterThanOrEqual(43.5)
}

export async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible()
  for (let index = 0; index < 120; index++) {
    await page.keyboard.press("Tab")
    if (await target.evaluate(element => document.activeElement === element)) break
  }
  await expect(target).toBeFocused()
  expect(await target.evaluate(element => element.matches(":focus-visible")), "keyboard focus must paint").toBe(true)
}
