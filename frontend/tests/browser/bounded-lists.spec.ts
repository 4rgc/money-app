import type { APIRequestContext, Page } from "@playwright/test"
import { expect, test } from "./fixtures"
import { test as merchantTest } from "./merchant-review-fixtures"
import { selectOrCreateAccount } from "./account-helpers"

type Workspace = { api: APIRequestContext; page: Page; productionUrl: string }
type Row = { date: string; description: string; amount: string; category?: string }

const fictionalRows = (prefix: string, count: number): Row[] =>
  Array.from({ length: count }, (_, index) => ({
    date: `2026-${String(Math.floor(index / 28) % 12 + 1).padStart(2, "0")}-${String(index % 28 + 1).padStart(2, "0")}`,
    description: `Fictional ${prefix} record ${String(index + 1).padStart(4, "0")}`,
    amount: "-1.23",
    category: `Fictional category ${String(index + 1).padStart(4, "0")}`,
  }))

async function waitForStableRegion(region: ReturnType<Page["locator"]>): Promise<boolean> {
  return region.evaluate(element => new Promise<boolean>(resolve => {
    let previous = ""
    let unchangedFrames = 0
    let frames = 0
    const sample = () => {
      const rect = element.getBoundingClientRect()
      const current = [
        element.style.maxBlockSize,
        rect.top,
        rect.height,
        element.clientHeight,
        element.scrollTop,
        window.scrollY,
      ].join(":")
      unchangedFrames = current === previous ? unchangedFrames + 1 : 0
      previous = current
      frames += 1
      if (unchangedFrames >= 3) resolve(true)
      else if (frames >= 60) resolve(false)
      else requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }))
}

async function post(shell: Workspace, path: string, data: unknown) {
  const response = await shell.api.post(`${shell.productionUrl}${path}`, {
    headers: { Origin: shell.productionUrl }, data,
  })
  expect(response.ok(), await response.text()).toBe(true)
  return response.json()
}

async function seed(shell: Workspace, rows: Row[], account: string) {
  const preview = await post(shell, "/api/preview", {
    account,
    source: ["Date,Description,Amount", ...rows.map(row =>
      `${row.date},${row.description},${row.amount}`)].join("\n"),
    mapping: {
      date: "Date", description: "Description", amount: "Amount",
      date_format: "%Y-%m-%d", expense_positive: false,
    },
  }) as { token: string; rows: unknown[] }
  await post(shell, "/api/commit", {
    token: preview.token, selected: preview.rows.map((_, index) => index),
  })
  const saved = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json() as {
    id: number; description: string
  }[]
  for (const row of rows) {
    const transaction = saved.find(item => item.description === row.description)
    if (!transaction || !row.category) continue
    await post(shell, "/api/update", {
      id: transaction.id,
      expected: { kind: "expense", category: "Uncategorized", irregular: false, group_name: "" },
      changes: { kind: "expense", category: row.category, irregular: false, group_name: "" },
    })
  }
  return saved
}

async function exerciseGeometry(page: Page, region: ReturnType<Page["locator"]>, rowSelector: string) {
  for (const { width, zoom } of [
    { width: 320, zoom: 1 },
    { width: 768, zoom: 1 },
    { width: 1440, zoom: 1 },
    { width: 768, zoom: 2 },
    { width: 1440, zoom: 2 },
  ]) {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 800 })
      await page.emulateMedia({ colorScheme })
      await page.evaluate((factor) => { document.documentElement.style.zoom = String(factor) }, zoom)
      await region.evaluate(element => { element.scrollTop = 0 })
      await region.evaluate(element => element.scrollIntoView({ block: "center" }))
      const settled = await waitForStableRegion(region)
      expect(settled, `scroll-region layout did not settle at ${width}px, ${colorScheme}, ${zoom}x`).toBe(true)
      // The first scrollIntoView may use the previous viewport's measured
      // height. Reposition after that measurement changes the region size.
      await region.evaluate(element => element.scrollIntoView({ block: "center" }))
      expect(await waitForStableRegion(region),
        `scroll-region position did not settle at ${width}px, ${colorScheme}, ${zoom}x`).toBe(true)
      await expect(region).toBeVisible()
      const metrics = await region.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        const viewport = window.visualViewport
        return {
          clientHeight: element.clientHeight,
          scrollHeight: element.scrollHeight,
          top: rect.top,
          bottom: rect.bottom,
          viewportHeight: viewport?.height ?? window.innerHeight,
          documentHeight: document.documentElement.scrollHeight,
          viewportWidth: window.innerWidth,
          documentWidth: document.documentElement.scrollWidth,
        }
      })
      expect(metrics.scrollHeight, `internal vertical overflow at ${width}px, ${colorScheme}, ${zoom}x`).toBeGreaterThan(metrics.clientHeight)
      expect(metrics.top).toBeGreaterThanOrEqual(-2)
      expect(metrics.bottom).toBeLessThanOrEqual(metrics.viewportHeight + 2)
      // Merchant review also places its evidence editor below the queue at
      // narrow widths, so bound the whole document generously without
      // mistaking that separate panel for list growth.
      expect(metrics.documentHeight).toBeLessThan(metrics.viewportHeight * 5)
      expect(metrics.documentWidth).toBeLessThanOrEqual(metrics.viewportWidth)

      await region.focus()
      const outerScrollAfterFocus = await page.evaluate(() => window.scrollY)
      await page.keyboard.press("End")
      await expect(region.locator(rowSelector).last()).toBeInViewport()
      expect(await waitForStableRegion(region),
        `scroll-region changed after End at ${width}px, ${colorScheme}, ${zoom}x`).toBe(true)
      const after = await region.evaluate(element => ({
        top: element.scrollTop,
      }))
      expect(after.top).toBeGreaterThan(0)
      expect(await page.evaluate(() => window.scrollY)).toBe(outerScrollAfterFocus)
      await page.evaluate(() => { document.documentElement.style.zoom = "1" })
    }
  }
}

async function captureFinalScreenshot(
  page: Page,
  region: ReturnType<Page["locator"]>,
  filename: string,
) {
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.emulateMedia({ colorScheme: "dark" })
  await page.evaluate(() => { document.documentElement.style.zoom = "1" })
  await region.evaluate(element => { element.scrollTop = 0 })
  await page.evaluate(() => {
    window.scrollTo(0, 0)
    return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  })
  await page.screenshot({ path: test.info().outputPath(filename), fullPage: true })
}

async function verifyWheelContainment(page: Page, region: ReturnType<Page["locator"]>) {
  await page.setViewportSize({ width: 768, height: 800 })
  await page.evaluate(() => { document.documentElement.style.zoom = "1" })
  await region.evaluate(element => element.scrollIntoView({ block: "center" }))
  await region.evaluate(element => { element.scrollTop = element.scrollHeight })
  const before = await page.evaluate(() => window.scrollY)
  const box = await region.boundingBox()
  if (!box) throw new Error("Bounded list region is not laid out.")
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, 400)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before)
}

test("transactions keep a large persisted result set inside a keyboard-scrollable screen region", async ({ shell }) => {
  const rows = fictionalRows("transaction", 240)
  const saved = await seed(shell, rows, "Fictional bounded transactions")
  await shell.page.goto(`${shell.productionUrl}/#transactions`)
  const results = shell.page.locator("[data-scroll-region]").filter({ has: shell.page.getByTestId(`transaction-row-${saved.at(-1)!.id}`) })
  await expect(results.locator("[data-testid^='transaction-row-']")).toHaveCount(rows.length)
  await expect(shell.page.getByLabel("Search transactions", { exact: true })).toBeVisible()
  await exerciseGeometry(shell.page, results, "[data-testid^='transaction-row-']")
  await verifyWheelContainment(shell.page, results)
  await shell.page.setViewportSize({ width: 1440, height: 800 })
  await shell.page.emulateMedia({ colorScheme: "dark" })
  await shell.page.evaluate(() => {
    document.documentElement.style.zoom = "1"
  })
  await results.evaluate(element => { element.scrollTop = 0 })
  await results.evaluate(element => element.scrollIntoView({ block: "center" }))
  await results.evaluate(element => { element.scrollTop = 0 })
  expect(await waitForStableRegion(results)).toBe(true)
  const desktopTableStart = await results.evaluate(element => {
    const clip = element.getBoundingClientRect()
    const header = element.querySelector("thead")!.getBoundingClientRect()
    const firstRow = element.querySelector("tbody tr")!.getBoundingClientRect()
    const clipTop = clip.top + element.clientTop
    const clipBottom = clipTop + element.clientHeight
    return {
      headerFullyVisible: header.top >= clipTop && header.bottom <= clipBottom,
      firstRowFullyVisible: firstRow.top >= clipTop && firstRow.bottom <= clipBottom,
      horizontalOverflow: element.scrollWidth > element.clientWidth,
    }
  })
  expect(desktopTableStart.headerFullyVisible).toBe(true)
  expect(desktopTableStart.firstRowFullyVisible).toBe(true)
  expect(desktopTableStart.horizontalOverflow).toBe(true)
  expect(await results.locator("thead").evaluate(element => getComputedStyle(element).position)).toBe("sticky")
  expect(await results.evaluate(element => element.scrollTop)).toBe(0)
  await captureFinalScreenshot(shell.page, results, "transactions-bounded-list.png")

  await shell.page.evaluate(() => { document.documentElement.style.zoom = "1" })
  const last = saved.at(-1)!
  const first = saved[0]!
  await shell.page.getByTestId(`transaction-row-${last.id}`).getByRole("button", { name: last.description }).click()
  const editor = shell.page.getByRole("region", { name: "Transaction editor", exact: true })
  await editor.getByRole("textbox", { name: "Category", exact: true }).fill("Fictional retained draft")
  let writes = 0
  shell.page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/api/update")) writes++
  })
  await shell.page.getByTestId(`transaction-row-${first.id}`).getByRole("button", { name: first.description }).click()
  await shell.page.getByTestId(`transaction-row-${last.id}`).getByRole("button", { name: last.description }).click()
  await expect(editor.getByRole("textbox", { name: "Category", exact: true })).toHaveValue("Fictional retained draft")
  expect(writes).toBe(0)
})

test("large import preview rows scroll internally while setup and selection controls remain reachable", async ({ shell }) => {
  const { page, productionUrl } = shell
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto(`${productionUrl}/#imports`)
  await selectOrCreateAccount(page, "Fictional bounded import")
  const csv = ["Date,Description,Amount", ...fictionalRows("import", 240).map(row =>
    `${row.date},${row.description},${row.amount}`)].join("\n")
  await page.getByLabel("Statement file").setInputFiles({
    name: "fictional-bounded-list.csv", mimeType: "text/csv", buffer: Buffer.from(csv),
  })
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Mapping", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Preview", exact: true })).toBeVisible()
  const region = page.locator("[data-scroll-region]").filter({ has: page.getByLabel("Select source row 241", { exact: true }) })
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeVisible()
  await expect(page.getByLabel("Select source row 2", { exact: true })).toBeVisible()
  await exerciseGeometry(page, region, "li")
  await captureFinalScreenshot(page, region, "imports-bounded-list.png")
  await expect(page.getByLabel("Select source row 241", { exact: true })).toBeVisible()
})

test("overview keeps many persisted category rows bounded below the report controls", async ({ shell }) => {
  await seed(shell, fictionalRows("overview", 120), "Fictional bounded overview")
  await shell.page.goto(`${shell.productionUrl}/#overview`)
  const region = shell.page.locator("[data-scroll-region]").filter({ has: shell.page.getByText("Fictional category 0120", { exact: true }) })
  await expect(shell.page.getByRole("region", { name: "Report filters", exact: true })).toBeVisible()
  await expect(region.locator("dt")).toHaveCount(120)
  await exerciseGeometry(shell.page, region, "dt")
  await captureFinalScreenshot(shell.page, region, "overview-bounded-list.png")
})

merchantTest.describe("bounded merchant evidence queue", () => {
  merchantTest.use({
    merchantConfig: {
      rows: Array.from({ length: 20 }, (_, index) => ({
        country: "CA", description: `Fictional bounded merchant group ${String(index + 1).padStart(2, "0")}`,
        location: "Fictional Town",
      })),
      index: null,
    },
  })
  merchantTest("group queue remains bounded and keyboard-scrolls without moving the document", async ({ page, merchantUrl }) => {
    await page.setViewportSize({ width: 320, height: 800 })
    await page.goto(`${merchantUrl}/#merchant-review`)
    const queue = page.locator("[data-scroll-region]").filter({ has: page.getByRole("button", { name: /Fictional bounded merchant group 20/ }) })
    await expect(page.getByLabel("Country", { exact: true })).toBeVisible()
    await expect(queue.getByRole("button")).toHaveCount(20)
    await exerciseGeometry(page, queue, "button")
    await captureFinalScreenshot(page, queue, "merchant-review-bounded-list.png")
    await expect(page.getByRole("button", { name: "Next", exact: true })).toBeVisible()
    await expect(page.getByText("Groups 1–20 of 20", { exact: true })).toBeVisible()
  })
})
