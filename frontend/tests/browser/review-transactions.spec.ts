import { test, expect } from "./fixtures"
import type { Page } from "@playwright/test"

async function run(page: Page, origin: string) {
  await page.goto(`${origin}/#review`)
  await page.getByRole("button", { name: "Run local categorization", exact: true }).click()
  await expect(page.getByRole("status").filter({ hasText: "Categorization complete." })).toBeVisible({ timeout: 20_000 })
}

test("review discloses individual dates, exact amounts and retained time without writes or automatic source reads", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  const headers = { "Content-Type": "application/json", Origin: productionUrl }
  const preview = await api.post(`${productionUrl}/api/preview`, { headers, data: {
    source: "Date,Description,Amount,Time,Notes\n2026-01-01,Fictional cafe,-12.37,09:42:17,<script>fictional</script>\n2026-01-03,Fictional cafe,-1234.56,19:15:02,Evening\n2026-01-01,Fictional cafe,-12.37,09:42:17,Repeated purchase",
    account: "Fictional café card", mapping: {},
  } })
  const setup = await preview.json() as { token: string }
  expect((await api.post(`${productionUrl}/api/commit`, { headers, data: { token: setup.token, selected: [0, 1, 2] } })).ok()).toBe(true)
  await run(page, productionUrl)
  const before = await (await api.get(`${productionUrl}/api/transactions`)).json()
  let writes = 0, sources = 0, pages = 0
  page.on("request", request => {
    if (request.method() === "POST") writes++
    if (request.url().includes("/api/transactions/source?")) sources++
    if (request.url().includes("/api/categorization/transactions?")) pages++
  })
  expect(pages).toBe(0)
  await page.getByText("View 3 transactions", { exact: true }).click()
  const list = page.getByRole("region", { name: "Transactions in this group", exact: true })
  await expect(list.getByRole("listitem")).toHaveCount(3)
  await expect(list.getByRole("listitem").first()).toContainText("2026-01-03")
  await expect(list.getByRole("listitem").first()).toContainText("-$1,234.56")
  await expect(list.getByText("-$12.37", { exact: true })).toHaveCount(2)
  await expect(list.getByText("Fictional café card", { exact: true })).toHaveCount(3)
  expect(sources).toBe(0)
  await list.getByText("Original source row", { exact: true }).first().click()
  await expect(list.getByText("19:15:02", { exact: true })).toBeVisible()
  expect(sources).toBe(1)
  await list.getByText("Original source row", { exact: true }).nth(2).click()
  await expect(list.getByText("<script>fictional</script>", { exact: true })).toBeVisible()
  await expect(page.locator("script").filter({ hasText: "fictional</script>" })).toHaveCount(0)
  expect(writes).toBe(0)
  expect(await (await api.get(`${productionUrl}/api/transactions`)).json()).toEqual(before)
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await page.setViewportSize({ width: 320, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})

test("all occurrences remain reachable through transaction pagination without changing category drafts", async ({ shell }) => {
  const { page } = shell
  await shell.seedReviewTransactions(Array.from({ length: 23 }, () => "Fictional repeated shop"))
  await run(page, shell.productionUrl)
  await page.getByRole("combobox", { name: "Category", exact: true }).click()
  await page.getByRole("option", { name: "Groceries", exact: true }).click()
  await page.getByText("View 23 transactions", { exact: true }).click()
  const list = page.getByRole("region", { name: "Transactions in this group", exact: true })
  await expect(list.getByRole("listitem")).toHaveCount(20)
  await expect(list.getByRole("listitem").first()).toContainText("2026-01-23")
  await list.getByRole("button", { name: "Next transactions", exact: true }).click()
  await expect(list.getByRole("listitem")).toHaveCount(3)
  await expect(list.getByText("21–23 of 23 transactions", { exact: true })).toBeVisible()
  await expect(list.getByRole("listitem").first()).toContainText("2026-01-03")
  await expect(page.getByRole("combobox", { name: "Category", exact: true })).toContainText("Groceries")
  await list.getByRole("button", { name: "Previous transactions", exact: true }).click()
  await expect(list.getByRole("listitem")).toHaveCount(20)
})

test("a late prior-group page cannot populate the selected group; failed reads offer retry", async ({ shell }) => {
  const { page } = shell
  await shell.seedReviewTransactions(["Fictional alpha shop", "Fictional beta shop"])
  await run(page, shell.productionUrl)
  let release!: () => void, arrived!: () => void, fulfilled!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const intercepted = new Promise<void>(resolve => { arrived = resolve })
  const completed = new Promise<void>(resolve => { fulfilled = resolve })
  let first = true, fail = false
  await page.route("**/api/categorization/transactions?**", async route => {
    if (first) {
      first = false
      const response = await route.fetch()
      arrived(); await gate; await route.fulfill({ response }); fulfilled()
    } else if (fail) await route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"Unavailable"}' })
    else await route.continue()
  })
  await page.getByText("View 1 transaction", { exact: true }).click()
  await intercepted
  await page.locator('[aria-label="Review groups"]').getByRole("button").filter({ hasText: "Fictional beta shop" }).first().click()
  await page.getByText("View 1 transaction", { exact: true }).click()
  const list = page.getByRole("region", { name: "Transactions in this group", exact: true })
  await expect(list).toContainText("Fictional beta shop")
  release(); await completed
  await expect(list).not.toContainText("Fictional alpha shop")
  // Closing disclosure destroys its page state; retry reads the current group only.
  await page.getByText("View 1 transaction", { exact: true }).click()
  fail = true
  await page.getByText("View 1 transaction", { exact: true }).click()
  await expect(list.getByRole("alert")).toContainText("Could not verify")
  fail = false
  await list.getByRole("button", { name: "Retry transactions", exact: true }).click()
  await expect(list).toContainText("Fictional beta shop")
})

test("mismatched transaction page identity and stale revision responses are not displayed", async ({ shell }) => {
  const { page } = shell
  await shell.seedReviewTransactions(["Fictional identity-bound purchase"])
  await run(page, shell.productionUrl)
  let conflict = false
  await page.route("**/api/categorization/transactions?**", async route => {
    if (conflict) {
      await route.fulfill({ status: 409, contentType: "application/json", body: '{"error":"Review group changed."}' })
    } else {
      const response = await route.fetch()
      const body = await response.json() as { offset: number }
      await route.fulfill({ response, json: { ...body, offset: body.offset + 20 } })
    }
  })
  await page.getByText("View 1 transaction", { exact: true }).click()
  const list = page.getByRole("region", { name: "Transactions in this group", exact: true })
  await expect(list.getByRole("alert")).toContainText("Could not verify")
  await expect(list.getByRole("listitem")).toHaveCount(0)
  conflict = true
  await list.getByRole("button", { name: "Retry transactions", exact: true }).click()
  await expect(list.getByRole("alert")).toContainText("Reload the queue")
  await expect(list.getByRole("listitem")).toHaveCount(0)
})

test.describe("sample purchase isolation", () => {
  test.use({ sampleDescriptions: ["Fictional prepared sample"] })
  test("prepared samples do not request or show ledger purchases", async ({ shell }) => {
    const { page } = shell
    await shell.seedReviewTransactions(["Fictional ledger purchase"])
    await run(page, shell.productionUrl)
    let reads = 0
    page.on("request", request => { if (request.url().includes("/api/categorization/transactions?")) reads++ })
    await page.getByRole("combobox", { name: "Review source", exact: true }).click()
    await page.getByRole("option", { name: "Prepared samples", exact: true }).click()
    await page.getByRole("button", { name: "Run local categorization", exact: true }).click()
    await expect(page.getByRole("heading", { name: "Fictional prepared sample", exact: true })).toBeVisible()
    await expect(page.getByText(/^View \d+ transactions?$/)).toHaveCount(0)
    await expect(page.getByRole("region", { name: "Transactions in this group", exact: true })).toHaveCount(0)
    expect(reads).toBe(0)
  })
  test("a delayed ledger purchase read cannot populate prepared sample details", async ({ shell }) => {
    const { page } = shell
    await shell.seedReviewTransactions(["Fictional ledger-only purchase"])
    await run(page, shell.productionUrl)
    let release!: () => void, arrived!: () => void, fulfilled!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const intercepted = new Promise<void>(resolve => { arrived = resolve })
    const completed = new Promise<void>(resolve => { fulfilled = resolve })
    await page.route("**/api/categorization/transactions?**", async route => {
      const response = await route.fetch()
      arrived(); await gate; await route.fulfill({ response }); fulfilled()
    })
    await page.getByText("View 1 transaction", { exact: true }).click()
    await intercepted
    await page.getByRole("combobox", { name: "Review source", exact: true }).click()
    await page.getByRole("option", { name: "Prepared samples", exact: true }).click()
    await page.getByRole("button", { name: "Run local categorization", exact: true }).click()
    await expect(page.getByRole("heading", { name: "Fictional prepared sample", exact: true })).toBeVisible()
    release(); await completed
    await expect(page.getByRole("region", { name: "Transactions in this group", exact: true })).toHaveCount(0)
    await expect(page.getByText("Fictional ledger-only purchase", { exact: true })).toHaveCount(0)
  })
})
