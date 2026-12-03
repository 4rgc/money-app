import { randomBytes } from "node:crypto"
import type { APIRequestContext, Locator, Page, Route } from "@playwright/test"
import { expect, test } from "./fixtures"
import { openImports, seedAccount } from "./account-helpers"

const rulePayload = (account: number, changes: Record<string, unknown> = {}) => ({
  account_id: account, rule_id: null, expected_revision: 0, operation_id: randomBytes(16).toString("hex"),
  effective_from: "2017-01-01", effective_to: null, billing_currency: "CAD", fee_percent: "2.5",
  rounding: "half_up", enabled: true, ...changes,
})
async function saveRuleByApi(api: APIRequestContext, url: string, payload: Record<string, unknown>) {
  const response = await api.post(`${url}/api/accounts/conversion-rules`, { headers: { Origin: url }, data: payload })
  expect(response.ok()).toBe(true)
  return (await response.json() as { result: { rule_id: number; revision: number } }).result
}
async function openRules(page: Page, url: string, account: string) {
  await openImports(page, url)
  await expect(page.getByRole("heading", { name: "Foreign-currency charges", exact: true })).toBeVisible()
  await page.getByLabel("Account for this rule", { exact: true }).selectOption({ label: account })
  await expect(page.getByRole("heading", { name: `Saved rules for ${account}` })).toBeVisible()
}
async function fillRule(page: Page, values: { from?: string; to?: string; fee?: string; currency?: string; rounding?: string }) {
  if (values.from !== undefined) await page.getByLabel("First day").fill(values.from)
  if (values.to !== undefined) await page.getByLabel("Last day (optional)").fill(values.to)
  if (values.currency) await page.getByLabel("Account bills in").selectOption(values.currency)
  if (values.fee !== undefined) await page.getByLabel("Conversion fee (percent)").fill(values.fee)
  if (values.rounding) await page.getByLabel("Rounding").selectOption(values.rounding)
}
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible()
  for (let index = 0; index < 80; index++) {
    await page.keyboard.press("Tab")
    if (await target.evaluate(element => document.activeElement === element)) break
  }
  await expect(target).toBeFocused()
  expect(await target.evaluate(element => element.matches(":focus-visible")), "keyboard focus must paint").toBe(true)
}
const forbiddenRequests = (page: Page) => {
  const external: string[] = []
  page.on("request", request => { if (!request.url().startsWith("http://127.0.0.1")) external.push(request.url()) })
  return external
}
async function refreshByFictionalProvider(page: Page, shell: { seedExchangeRates(gap?: boolean): Promise<void> }, url: string, api: APIRequestContext, gap = false) {
  await page.route("**/api/exchange-rates/refresh", async (route: Route) => {
    await shell.seedExchangeRates(gap)
    const cache = await (await api.get(`${url}/api/exchange-rates/status`)).json()
    await route.fulfill({ json: { refreshed: true, changed: true, error: null, checked_at: "2017-01-09T18:00:00+00:00", holidays: { refreshed: true, changed: false, error: null, checked_at: "2017-01-09T18:00:00+00:00" }, cache } })
  })
}

test("save a rule, reopen it, and see the expected charge once fictional rates are stored", async ({ shell }) => {
  const { page, api, productionUrl: url } = shell
  const external = forbiddenRequests(page)
  await seedAccount(api, url, "Fictional Amex")
  await refreshByFictionalProvider(page, shell, url, api)
  await openRules(page, url, "Fictional Amex")
  await expect(page.getByText("Fictional Amex has no conversion rule yet.")).toBeVisible()
  await expect(page.getByText("No Bank of Canada rates are stored yet.")).toBeVisible()
  await page.getByRole("button", { name: "Add a rule" }).click()
  await expect(page.getByLabel("First day")).toBeFocused()
  await page.getByRole("button", { name: "Save rule" }).click()
  await expect(page.getByRole("alert").filter({ hasText: "Enter the first day this rule applies." })).toBeFocused()
  await fillRule(page, { from: "2017-01-01", fee: "2.5" })
  await expect(page.getByText("Fictional Amex bills purchases in other currencies in CAD, using the Bank of Canada rate for the purchase date plus a 2.5% fee, rounded half up.").first()).toBeVisible()
  await page.getByRole("button", { name: "Save rule" }).click()
  await expect(page.getByRole("status").filter({ hasText: "Saved rule for Fictional Amex, 2017-01-01 onward." })).toBeFocused()
  await page.reload()
  await page.getByLabel("Account for this rule", { exact: true }).selectOption({ label: "Fictional Amex" })
  await expect(page.getByText("2017-01-01 onward · revision 1 · bills in CAD · fee 2.5%")).toBeVisible()

  await page.getByLabel("Purchase date").fill("2017-01-07")
  await page.getByLabel("Purchase amount").fill("12.34")
  await page.getByRole("button", { name: "Calculate expected charge" }).click()
  const result = page.getByRole("status").filter({ hasText: "No expected charge" })
  await expect(result).toContainText("No Bank of Canada rates are stored on this computer.")
  await page.getByRole("button", { name: "Refresh rates" }).click()
  await expect(page.getByText("Rates up to Jan 6, 2017 (8 rates since Jan 3, 2017), downloaded 2017-01-09 00:00 UTC.")).toBeVisible()
  await expect(page.getByRole("status").filter({ hasText: "Checked 2017-01-09 18:00 UTC" })).toBeFocused()
  await page.getByRole("button", { name: "Calculate expected charge" }).click()
  const expected = page.getByRole("status").filter({ hasText: "A USD 12.34 purchase on 2017-01-07 is expected to post as CAD 17.20 on Fictional Amex." })
  await expect(expected).toBeFocused()
  await expect(expected).toContainText("Rate asked for2017-01-07")
  await expect(expected).toContainText("2017-01-06, the last day the Bank of Canada published before 2017-01-07")
  await expect(expected).toContainText("1 USD = 1.36 CAD")
  await expect(expected).toContainText("2.5% (multiplier 1.025)")
  const stored = await page.evaluate(async () => ({ local: localStorage.length, session: sessionStorage.length, databases: (await indexedDB.databases()).length }))
  expect(stored).toEqual({ local: 0, session: 0, databases: 0 })
  expect(external).toEqual([])
})

test("an unsaved draft survives leaving and returning, and a PayPal account is not offered", async ({ shell }) => {
  const { page, api, productionUrl: url } = shell
  await seedAccount(api, url, "Fictional Amex")
  await api.post(`${url}/api/accounts`, { headers: { Origin: url }, data: { name: "Fictional PayPal", operation_id: randomBytes(16).toString("hex"), account_type: "paypal" } })
  await openRules(page, url, "Fictional Amex")
  await expect(page.getByLabel("Account for this rule", { exact: true }).getByRole("option", { name: "Fictional PayPal" })).toHaveCount(0)
  await page.getByRole("button", { name: "Add a rule" }).click()
  await fillRule(page, { from: "2018-03-01", to: "2018-12-31", fee: "1.75", currency: "USD", rounding: "down" })
  await page.getByRole("link", { name: "Transactions" }).first().click()
  await expect(page.getByRole("heading", { name: "Transactions", exact: true }).first()).toBeVisible()
  await page.getByRole("link", { name: "Imports" }).first().click()
  await expect(page.getByLabel("First day")).toHaveValue("2018-03-01")
  await expect(page.getByLabel("Last day (optional)")).toHaveValue("2018-12-31")
  await expect(page.getByLabel("Conversion fee (percent)")).toHaveValue("1.75")
  await expect(page.getByLabel("Account bills in")).toHaveValue("USD")
  await expect(page.getByLabel("Rounding")).toHaveValue("down")
  await page.getByRole("button", { name: "Discard edits" }).click()
  await expect(page.getByRole("button", { name: "Add a rule" })).toBeFocused()
})

test("a rule saved elsewhere while editing is shown beside the draft and resolved explicitly", async ({ shell }) => {
  const { page, api, productionUrl: url } = shell
  const account = await seedAccount(api, url, "Fictional Amex")
  const first = await saveRuleByApi(api, url, rulePayload(account.id))
  await openRules(page, url, "Fictional Amex")
  await page.getByRole("button", { name: "Edit the 2017-01-01 onward rule for Fictional Amex" }).click()
  await fillRule(page, { fee: "3" })
  await saveRuleByApi(api, url, rulePayload(account.id, { rule_id: first.rule_id, expected_revision: 1, fee_percent: "1.5" }))
  await page.getByRole("button", { name: "Save rule" }).click()
  const conflict = page.getByRole("alert").filter({ hasText: "This rule was saved again after you started editing." })
  await expect(conflict).toBeFocused()
  await expect(conflict).toContainText("It is now revision 2: 2017-01-01 onward, bills in CAD, fee 1.5%")
  await expect(page.getByLabel("Conversion fee (percent)")).toHaveValue("3")
  await expect(page.getByRole("button", { name: "Save rule" })).toBeDisabled()
  await expect(page.getByText("Earlier versions (1)")).toBeVisible()
  await page.getByRole("button", { name: "Apply my edits to revision 2" }).click()
  await expect(page.getByLabel("First day")).toBeFocused()
  await page.getByRole("button", { name: "Save rule" }).click()
  await expect(page.getByText("2017-01-01 onward · revision 3 · bills in CAD · fee 3%")).toBeVisible()
  const history = await (await api.get(`${url}/api/accounts/conversion-rules?account_id=${account.id}&include_history=1`)).json() as { history: { revision: number; fee_percent: string }[] }
  expect(history.history.map(item => [item.revision, item.fee_percent])).toEqual([[1, "2.5"], [2, "1.5"], [3, "3"]])
})

test("a second rule that overlaps is refused with the other rule's dates and can be fixed", async ({ shell }) => {
  const { page, api, productionUrl: url } = shell
  const account = await seedAccount(api, url, "Fictional Amex")
  await saveRuleByApi(api, url, rulePayload(account.id, { effective_to: "2017-12-31" }))
  await openRules(page, url, "Fictional Amex")
  await page.getByRole("button", { name: "Add a rule" }).click()
  await fillRule(page, { from: "2017-06-01", fee: "2" })
  await page.getByRole("button", { name: "Save rule" }).click()
  const conflict = page.getByRole("alert").filter({ hasText: "already covers 2017-01-01 to 2017-12-31" })
  await expect(conflict).toBeFocused()
  await fillRule(page, { from: "2018-01-01" })
  await expect(conflict).toHaveCount(0)
  await page.getByRole("button", { name: "Save rule" }).click()
  await expect(page.getByText("2018-01-01 onward · revision 1 · bills in CAD · fee 2%")).toBeVisible()
})

test("a lost save reply locks the form, then checks the saved receipt without a second save", async ({ shell }) => {
  const { page, api, productionUrl: url } = shell
  await seedAccount(api, url, "Fictional Amex")
  const operations: string[] = []
  let drop: "after-save" | "before-save" | null = "after-save"
  await page.route("**/api/accounts/conversion-rules", async (route, request) => {
    if (request.method() !== "POST") return route.continue()
    operations.push((request.postDataJSON() as { operation_id: string }).operation_id)
    if (drop === "after-save") { await route.fetch(); drop = null; return route.abort() }
    if (drop === "before-save") { drop = null; return route.abort() }
    return route.continue()
  })
  await openRules(page, url, "Fictional Amex")
  await page.getByRole("button", { name: "Add a rule" }).click()
  await fillRule(page, { from: "2017-01-01", to: "2017-12-31", fee: "2.5" })
  await page.getByRole("button", { name: "Save rule" }).click()
  await expect(page.getByText("Save not confirmed")).toBeVisible()
  await expect(page.getByLabel("First day")).toBeDisabled()
  await expect(page.getByLabel("Account for this rule", { exact: true })).toBeDisabled()
  await page.getByRole("button", { name: "Check whether the rule was saved" }).click()
  await expect(page.getByRole("status").filter({ hasText: "Confirmed saved rule for Fictional Amex" })).toBeFocused()
  await expect(page.getByText("2017-01-01 to 2017-12-31 · revision 1")).toBeVisible()
  expect(operations).toHaveLength(1)

  drop = "before-save"
  await page.getByRole("button", { name: "Add a rule" }).click()
  await fillRule(page, { from: "2018-01-01", fee: "0", rounding: "half_even" })
  await page.getByRole("button", { name: "Save rule" }).click()
  await page.getByRole("button", { name: "Check whether the rule was saved" }).click()
  await expect(page.getByText("This rule was not saved. You can send the same save again.")).toBeVisible()
  await page.getByRole("button", { name: "Save the same rule again" }).click()
  await expect(page.getByText("2018-01-01 onward · revision 1 · bills in CAD · fee 0%")).toBeVisible()
  expect(operations).toHaveLength(3)
  expect(operations[2]).toBe(operations[1])
})

test("a failed public refresh keeps stored rates, names what to do and can be retried by keyboard", async ({ shell }) => {
  const { page, api, productionUrl: url } = shell
  await seedAccount(api, url, "Fictional Amex")
  await shell.seedExchangeRates(true)
  let mode: "provider-failure" | "offline" | "ok" = "provider-failure"
  await page.route("**/api/exchange-rates/refresh", async route => {
    if (mode === "offline") return route.abort()
    const cache = await (await api.get(`${url}/api/exchange-rates/status`)).json()
    if (mode === "provider-failure") return route.fulfill({ json: { refreshed: false, changed: false, checked_at: null, holidays: { refreshed: true, changed: false, error: null, checked_at: "2017-01-09T18:00:00+00:00" }, cache,
      error: "Public exchange rates could not be refreshed. Cached data was retained." } })
    await shell.seedExchangeRates(false)
    return route.fulfill({ json: { refreshed: true, changed: true, error: null, checked_at: "2017-01-09T18:00:00+00:00", holidays: { refreshed: true, changed: false, error: null, checked_at: "2017-01-09T18:00:00+00:00" }, 
      cache: await (await api.get(`${url}/api/exchange-rates/status`)).json() } })
  })
  await openRules(page, url, "Fictional Amex")
  await expect(page.getByText("Rates up to Jan 5, 2017")).toBeVisible()
  const refresh = page.getByRole("button", { name: "Refresh rates" })
  await tabTo(page, refresh)
  await page.keyboard.press("Enter")
  await expect(page.getByRole("alert").filter({ hasText: "Cached data was retained." })).toBeVisible()
  await expect(page.getByText("Rates up to Jan 5, 2017 (6 rates since Jan 3, 2017)")).toBeVisible()
  const retry = page.getByRole("button", { name: "Try refreshing again" })
  await expect(retry).toBeVisible()
  mode = "offline"
  await retry.focus()
  await page.keyboard.press("Space")
  await expect(page.getByText("The local app did not answer the refresh. Stored rates were not changed. Try again.")).toBeVisible()
  mode = "ok"
  await page.getByRole("button", { name: "Try refreshing again" }).focus()
  await page.keyboard.press("Enter")
  await expect(page.getByText("New rates were stored.")).toBeVisible()
  await expect(page.getByText("Rates up to Jan 5, 2017")).toHaveCount(0)
  await expect(page.getByText("Rates up to Jan 6, 2017")).toBeVisible()
})

test("unavailable rates and rules explain the cause in plain words", async ({ shell }) => {
  const { page, api, productionUrl: url } = shell
  const account = await seedAccount(api, url, "Fictional Amex")
  await saveRuleByApi(api, url, rulePayload(account.id, { effective_from: "2017-01-07" }))
  await shell.seedExchangeRates(true)
  await openRules(page, url, "Fictional Amex")
  const calculate = async (date: string, currency = "USD") => {
    await page.getByLabel("Purchase currency").selectOption(currency)
    await page.getByLabel("Purchase date").fill(date)
    await page.getByLabel("Purchase amount").fill(currency === "JPY" ? "1500" : "12.34")
    await page.getByRole("button", { name: "Calculate expected charge" }).click()
  }
  const status = page.locator('[data-focus="calc"]')
  await calculate("2017-01-03")
  await expect(status).toContainText("Fictional Amex has no turned-on rule covering 2017-01-03. Save a rule that includes that day.")
  await calculate("2017-01-04")
  await expect(status).toContainText("Fictional Amex has no turned-on rule covering 2017-01-04.")
  await saveRuleByApi(api, url, rulePayload(account.id, { effective_from: "2017-01-01", effective_to: "2017-01-06", rounding: "down" }).valueOf())
  await calculate("2017-01-06")
  await expect(status).toContainText("The Bank of Canada has not published a rate for 2017-01-06 yet")
  await calculate("2017-01-05", "JPY")
  await expect(status).toContainText("A JPY 1,500 purchase on 2017-01-05 is expected to post as CAD 13.99")
})

for (const colorScheme of ["light", "dark"] as const) {
  test(`rules, conflict, uncertain and rate states reflow at 320px with 44px controls in ${colorScheme}`, async ({ shell }, info) => {
    const { page, api, productionUrl: url } = shell
    const account = await seedAccount(api, url, "Fictional Amex with a deliberately very long account name for wrapping")
    const first = await saveRuleByApi(api, url, rulePayload(account.id))
    await shell.seedExchangeRates(true)
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" })
    const name = "Fictional Amex with a deliberately very long account name for wrapping"
    const measure = async (context: string) => {
      const layout = await page.evaluate(() => {
        const rules = document.querySelector('[aria-labelledby="account-rules-heading"]')!
        const controls = Array.from(rules.querySelectorAll("button, select, input:not([type=checkbox])")).filter(element => element.getClientRects().length)
        const checkbox = rules.querySelector<HTMLInputElement>("input[type=checkbox]")?.closest("label")
        return {
          viewport: innerWidth, document: document.documentElement.scrollWidth,
          overflow: Array.from(rules.querySelectorAll("*")).filter(element => element.getClientRects().length && element.getBoundingClientRect().right > innerWidth + 1)
            .slice(0, 5).map(element => `${element.tagName}.${element.className}`.slice(0, 80)),
          short: [...controls, ...(checkbox ? [checkbox] : [])].filter(element => element.getBoundingClientRect().height < 43.5)
            .map(element => `${element.tagName} ${element.id || element.textContent?.slice(0, 30)} ${element.getBoundingClientRect().height}`),
          scheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
          background: getComputedStyle(document.body).backgroundColor,
        }
      })
      const contrast = await page.locator('[aria-labelledby="account-rules-heading"]').evaluate(root => {
        const canvas = document.createElement("canvas")
        canvas.width = canvas.height = 1
        const painter = canvas.getContext("2d", { willReadFrequently: true })!
        const rgba = (color: string) => {
          painter.clearRect(0, 0, 1, 1); painter.fillStyle = color; painter.fillRect(0, 0, 1, 1)
          const data = painter.getImageData(0, 0, 1, 1).data
          return [data[0], data[1], data[2], data[3] / 255]
        }
        const blend = (fg: number[], bg: number[]) => fg.slice(0, 3).map((channel, index) => channel * fg[3] + bg[index] * (1 - fg[3]))
        const background = (element: Element) => {
          const chain: Element[] = []
          for (let current: Element | null = element; current; current = current.parentElement) chain.unshift(current)
          return chain.reduce((bg, parent) => blend(rgba(getComputedStyle(parent).backgroundColor), bg), [255, 255, 255])
        }
        const luminance = (rgb: number[]) => rgb.map(value => {
          const c = value / 255
          return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4
        }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0)
        return Array.from(root.querySelectorAll("*")).filter(element => element.getClientRects().length && !element.closest(":disabled") &&
          (element.matches("input, select") || Array.from(element.childNodes).some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())))
          .map(element => {
            const bg = background(element), fg = blend(rgba(getComputedStyle(element).color), bg)
            const [a, b] = [luminance(fg), luminance(bg)]
            return { text: element.textContent?.trim().slice(0, 40), ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) }
          }).filter(item => item.ratio < 4.5)
      })
      expect(contrast, `${context} text below 4.5:1`).toEqual([])
      expect(layout.scheme).toBe(colorScheme)
      expect(layout.document, `${context} ${JSON.stringify(layout)}`).toBeLessThanOrEqual(layout.viewport + 1)
      expect(layout.overflow, context).toEqual([])
      expect(layout.short, context).toEqual([])
    }
    for (const width of [320, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto("about:blank")
      await openRules(page, url, name)
      await page.getByRole("button", { name: `Edit the 2017-01-01 onward rule for ${name}` }).click()
      await fillRule(page, { fee: "3" })
      await measure(`${colorScheme} ${width} editing`)
      if (width === 320) {
        await saveRuleByApi(api, url, rulePayload(account.id, { rule_id: first.rule_id, expected_revision: 1, fee_percent: "1.5" }))
        await page.getByRole("button", { name: "Save rule" }).click()
        await expect(page.getByText("This rule was saved again after you started editing.")).toBeVisible()
        await measure(`${colorScheme} ${width} stale`)
        await page.getByLabel("Purchase date").fill("2017-01-05")
        await page.getByLabel("Purchase amount").fill("12.34")
        await page.getByRole("button", { name: "Calculate expected charge" }).click()
        await expect(page.getByText("expected to post as CAD 17.03")).toBeVisible()
        await measure(`${colorScheme} ${width} expected charge`)
        await page.screenshot({ path: info.outputPath(`account-rules-${colorScheme}-${width}.png`), fullPage: true, animations: "disabled" })
      } else {
        await page.screenshot({ path: info.outputPath(`account-rules-${colorScheme}-${width}.png`), fullPage: true, animations: "disabled" })
      }
    }
  })
}

test("a 200%-zoomed narrow window keeps rule fields in one readable column", async ({ shell }, info) => {
  const { page, api, productionUrl: url } = shell
  await seedAccount(api, url, "Fictional Amex")
  await page.setViewportSize({ width: 640, height: 900 })
  await openRules(page, url, "Fictional Amex")
  await page.getByRole("button", { name: "Add a rule" }).click()
  await page.evaluate(() => { document.documentElement.style.zoom = "2" })
  const box = await page.getByLabel("Conversion fee (percent)").boundingBox()
  expect(box!.width).toBeGreaterThan(150)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(640 + 1)
  await page.screenshot({ path: info.outputPath("account-rules-zoom-200.png"), fullPage: true, animations: "disabled" })
})
