import { readFile } from "node:fs/promises"
import { test, expect, fictionalIndex, fictionalRows } from "./merchant-review-fixtures"

test("configured flow: lazy options, full evidence, explicit search/confirmation and local current-gold export", async ({ page, merchantUrl }) => {
  let optionCalls = 0
  page.on("request", request => { if (request.url().includes("/merchant-review/options")) optionCalls++ })
  await page.goto(`${merchantUrl}/#merchant-review`)
  const queue = page.getByRole("navigation", { name: "Merchant evidence groups" })
  await queue.getByRole("button", { name: /Fictional billing text 42/ }).click()
  const editor = page.getByRole("article")
  await expect(editor).toContainText("2 occurrence(s)")
  expect(optionCalls).toBe(0)
  await editor.getByText("Source evidence and provenance").click()
  await expect(editor).toContainText("fictional-prepared.csv")
  await editor.getByRole("button", { name: "Initial suggestions", exact: true }).click()
  await expect(editor.getByRole("radio")).toHaveCount(10)
  await expect(editor.getByRole("radio", { checked: true })).toHaveCount(0)
  await editor.getByLabel("Search local merchant names").fill("Zephyr Grocer")
  await editor.getByRole("button", { name: "Search local index", exact: true }).click()
  await expect(editor).toContainText("11 Fictional Lane")
  await expect(editor).toContainText("Source business type: grocery")
  await editor.getByText("Index provenance and snapshot").click()
  await expect(editor).toContainText("Snapshot:")
  const confirm = editor.getByRole("button", { name: "Confirm selected merchant/location" })
  await expect(confirm).toBeDisabled()
  await editor.getByRole("radio").check()
  const posted = page.waitForRequest(request => request.url().endsWith("/merchant-review/decide"))
  await confirm.click()
  const body = (await posted).postDataJSON() as Record<string, unknown>
  expect(body).toMatchObject({ action: "confirm_candidate", expected_revision: 0, search: "Zephyr Grocer" })
  expect(body.snapshot).toMatch(/^[a-f0-9]{64}$/)
  await page.getByLabel("Status", { exact: true }).selectOption("confirmed")
  await queue.getByRole("button", { name: /Fictional billing text 42/ }).click()
  await expect(editor).toContainText("Current merchant: Zephyr Grocer")
  const downloading = page.waitForEvent("download")
  await page.getByRole("button", { name: "Download confirmed labels CSV" }).click()
  const path = await (await downloading).path()
  const csv = await readFile(path!, "utf8")
  expect(csv).toContain("overture:fictional-10")
  expect(csv).toContain(",confirmed,")
  await expect(page.getByRole("status").filter({ hasText: "Downloaded current labels" })).toContainText("not a complete workspace backup")
})

test("known-name path persists unlinked, reuse identity is offered, later exact linkage creates gold", async ({ page, merchantUrl }) => {
  await page.goto(`${merchantUrl}/#merchant-review`)
  const queue = page.getByRole("navigation", { name: "Merchant evidence groups" })
  await queue.getByRole("button", { name: /Fictional unlinked billing 8/ }).click()
  const editor = page.getByRole("article")
  await editor.getByLabel("Known merchant name", { exact: true }).fill("Mistral Pharmacy")
  await editor.getByRole("button", { name: "Save known merchant name (not retrieval gold)", exact: true }).click()
  await expect(editor).toContainText("Current merchant: Mistral Pharmacy")
  await expect(editor).toContainText("Status: uncertain")
  const before = await (await page.request.get(`${merchantUrl}/api/merchant-review/export`)).text()
  expect(before).not.toContain("overture:fictional-11")
  await page.reload()
  await page.getByLabel("Status", { exact: true }).selectOption("uncertain")
  await queue.getByRole("button", { name: /Fictional unlinked billing 8/ }).click()
  await expect(editor.getByLabel("Reuse existing saved merchant identity")).toContainText("Mistral Pharmacy")
  await editor.getByLabel("Search local merchant names").fill("Mistral Pharmacy")
  await editor.getByRole("button", { name: "Search local index", exact: true }).click()
  await editor.getByRole("radio").check()
  await editor.getByRole("button", { name: "Confirm selected merchant/location" }).click()
  const after = await (await page.request.get(`${merchantUrl}/api/merchant-review/export`)).text()
  expect(after).toContain("overture:fictional-11")
})

test("mixed existing gold requires fresh acknowledgement for replacement or skip", async ({ page, merchantUrl }) => {
  await page.goto(`${merchantUrl}/#merchant-review`)
  await page.getByRole("navigation", { name: "Merchant evidence groups" }).getByRole("button", { name: /Fictional mixed-label/ }).click()
  const editor = page.getByRole("article")
  await expect(editor).toContainText("1 of 2 evidence rows already have confirmed labels")
  const skip = editor.getByRole("button", { name: "I’m not sure — skip this group" })
  await expect(skip).toBeDisabled()
  await editor.getByLabel("Search local merchant names").fill("Zephyr Grocer")
  await editor.getByRole("button", { name: "Search local index", exact: true }).click()
  await editor.getByRole("radio").check()
  const ack = editor.getByRole("checkbox")
  await ack.check()
  await expect(skip).toBeEnabled()
  await editor.getByLabel("Search local merchant names").fill("Mistral Pharmacy")
  await expect(ack).not.toBeChecked()
  await expect(editor.getByRole("radio", { checked: true })).toHaveCount(0)
  await ack.check()
  await skip.click()
  const info = await (await page.request.get(`${merchantUrl}/api/merchant-review/info`)).json()
  expect(info.country_counts.CA.evidence.confirmed).toBe(0)
})

test("409 conflict clears candidate but preserves typed name/search and allows refreshed retry", async ({ page, merchantUrl }) => {
  await page.route("**/api/merchant-review/decide", route => route.fulfill({
    status: 409, contentType: "application/json", body: JSON.stringify({ error: "fictional conflict" }),
  }))
  await page.goto(`${merchantUrl}/#merchant-review`)
  await page.getByRole("navigation", { name: "Merchant evidence groups" }).getByRole("button", { name: /Fictional billing text 42/ }).click()
  const editor = page.getByRole("article")
  await editor.getByLabel("Known merchant name", { exact: true }).fill("Typed fictional name")
  await editor.getByLabel("Search local merchant names").fill("Zephyr Grocer")
  await editor.getByRole("button", { name: "Search local index", exact: true }).click()
  await editor.getByRole("radio").check()
  await editor.getByRole("button", { name: "Confirm selected merchant/location" }).click()
  await expect(page.getByRole("status").filter({ hasText: "Your entered merchant name" })).toBeVisible()
  await expect(editor.getByLabel("Known merchant name", { exact: true })).toHaveValue("Typed fictional name")
  await expect(editor.getByLabel("Search local merchant names")).toHaveValue("Zephyr Grocer")
  await expect(editor.getByRole("button", { name: "Confirm selected merchant/location" })).toBeDisabled()
  await page.unroute("**/api/merchant-review/decide")
  await editor.getByRole("button", { name: "Search local index", exact: true }).click()
  await editor.getByRole("radio").check()
  await editor.getByRole("button", { name: "Confirm selected merchant/location" }).click()
  await expect(page.getByRole("status").filter({ hasText: "Exact local-index identity confirmed" })).toBeVisible()
})

test("pending controls freeze and draft/write lock survives leaving and returning to route", async ({ page, merchantUrl }) => {
  let release!: () => void
  const gate = new Promise<void>(done => { release = done })
  await page.route("**/api/merchant-review/decide", async route => {
    const response = await route.fetch()
    await gate
    await route.fulfill({ response })
  })
  await page.goto(`${merchantUrl}/#merchant-review`)
  await page.getByRole("navigation", { name: "Merchant evidence groups" }).getByRole("button", { name: /Fictional unlinked billing 8/ }).click()
  const name = page.getByLabel("Known merchant name", { exact: true })
  await name.fill("Fictional pending name")
  await page.getByRole("button", { name: "Save known merchant name (not retrieval gold)", exact: true }).click()
  await expect(name).toBeDisabled()
  await expect(page.getByLabel("Status", { exact: true })).toBeDisabled()
  await page.evaluate(() => { location.hash = "#overview" })
  await page.evaluate(() => { location.hash = "#merchant-review" })
  await expect(name).toHaveValue("Fictional pending name")
  await expect(name).toBeDisabled()
  release()
  await expect(page.getByRole("article")).toContainText("Current merchant: Fictional pending name")
})

test("stale option response cannot replace new search or selected group and drafts survive route changes", async ({ page, merchantUrl }) => {
  let release!: () => void
  const gate = new Promise<void>(done => { release = done })
  await page.route("**/api/merchant-review/options*", async route => {
    const response = await route.fetch()
    await gate
    await route.fulfill({ response })
  })
  await page.goto(`${merchantUrl}/#merchant-review`)
  const queue = page.getByRole("navigation", { name: "Merchant evidence groups" })
  await queue.getByRole("button", { name: /Fictional billing text 42/ }).click()
  await page.getByLabel("Known merchant name", { exact: true }).fill("Retained fictional draft")
  await page.getByLabel("Search local merchant names").fill("Zephyr Grocer")
  await page.getByRole("button", { name: "Search local index", exact: true }).click()
  await page.getByLabel("Search local merchant names").fill("New fictional search")
  await queue.getByRole("button", { name: /Fictional unlinked billing 8/ }).click()
  release()
  await expect(page.getByRole("radio")).toHaveCount(0)
  await page.evaluate(() => { location.hash = "#overview" })
  await page.evaluate(() => { location.hash = "#merchant-review" })
  await queue.getByRole("button", { name: /Fictional billing text 42/ }).click()
  await expect(page.getByLabel("Known merchant name", { exact: true })).toHaveValue("Retained fictional draft")
  await expect(page.getByLabel("Search local merchant names")).toHaveValue("New fictional search")
})

test("country filtering shows Japanese alias/full evidence, narrow OS themes have one heading and no overflow", async ({ page, merchantUrl }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto(`${merchantUrl}/#merchant-review`)
  await page.getByLabel("Country", { exact: true }).selectOption("JP")
  await expect(page.getByRole("navigation", { name: "Merchant evidence groups" }).getByRole("button", { name: /Sapporo Mart/ })).toHaveCount(1)
  await page.getByRole("button", { name: "Initial suggestions", exact: true }).click()
  await expect(page.getByRole("article")).toContainText("架空食品店")
  await expect(page.getByRole("article")).toContainText("Matched alias: Sapporo Mart")
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1)
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})

test("lost confirmation response stays visibly locked after current-state reload; no blind replay", async ({ page, merchantUrl }) => {
  let writes = 0
  await page.route("**/api/merchant-review/decide", async route => {
    writes++
    await route.fetch()
    await route.fulfill({ status: 500, contentType: "application/json", body: "{}" })
  })
  await page.goto(`${merchantUrl}/#merchant-review`)
  await page.getByRole("navigation", { name: "Merchant evidence groups" }).getByRole("button", { name: /Fictional billing text 42/ }).click()
  await page.getByLabel("Search local merchant names").fill("Zephyr Grocer")
  await page.getByRole("button", { name: "Search local index", exact: true }).click()
  await page.getByRole("radio").check()
  await page.getByRole("button", { name: "Confirm selected merchant/location" }).click()
  await expect(page.getByRole("alert")).toContainText("Save outcome unknown")
  await page.getByRole("button", { name: "Reload actual current state" }).click()
  await expect(page.getByRole("alert")).toContainText("stays locked")
  await expect(page.getByLabel("Known merchant name", { exact: true })).toBeDisabled()
  expect(writes).toBe(1)
})

test.describe("index missing", () => {
  test.use({ merchantConfig: { rows: fictionalRows, index: null } })
  test("supports known name and uncertain paths without fabricated suggestions", async ({ page, merchantUrl }) => {
    await page.goto(`${merchantUrl}/#merchant-review`)
    await expect(page.getByRole("status").filter({ hasText: "Merchant index unavailable" })).toBeVisible()
    await page.getByRole("navigation", { name: "Merchant evidence groups" }).getByRole("button", { name: /Fictional unlinked billing 8/ }).click()
    await page.getByLabel("Known merchant name", { exact: true }).fill("Fictional unlinked name")
    await page.getByRole("button", { name: "Save known merchant name (not retrieval gold)", exact: true }).click()
    await expect(page.getByRole("article")).toContainText("Status: uncertain")
    await page.getByRole("button", { name: "I’m not sure — skip this group" }).click()
    await expect(page.getByRole("status").filter({ hasText: "Marked uncertain" })).toBeVisible()
  })
})

test.describe("unconfigured", () => {
  test.use({ merchantConfig: null })
  test("explains optional setup without presenting budgeting actions", async ({ page, merchantUrl }) => {
    await page.goto(`${merchantUrl}/#merchant-review`)
    await expect(page.getByRole("heading", { name: "Merchant review is not configured" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Confirm selected merchant/location" })).toHaveCount(0)
  })
})

test.describe("pagination", () => {
  test.use({ merchantConfig: {
    rows: Array.from({ length: 23 }, (_, i) => ({ country: "CA", description: `Fictional page evidence ${i}`, location: "Fictional Town" })),
    index: fictionalIndex,
  } })
  test("paginates country/status filters and ignores a delayed older filter response", async ({ page, merchantUrl }) => {
    await page.goto(`${merchantUrl}/#merchant-review`)
    await expect(page.getByText("Groups 1–20 of 23", { exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Next", exact: true }).click()
    await expect(page.getByText("Groups 21–23 of 23", { exact: true })).toBeVisible()
    let release!: () => void
    const gate = new Promise<void>(done => { release = done })
    await page.route("**/api/merchant-review/groups*", async route => {
      const response = await route.fetch()
      if (new URL(route.request().url()).searchParams.get("country") === "CA") await gate
      await route.fulfill({ response })
    })
    await page.getByLabel("Country", { exact: true }).selectOption("CA")
    await page.getByLabel("Country", { exact: true }).selectOption("JP")
    await expect(page.getByText("No matching groups. Change the filters or refresh.")).toBeVisible()
    release()
    await expect(page.getByRole("article")).toHaveCount(0)
    await expect(page.getByLabel("Country", { exact: true })).toHaveValue("JP")
  })
})
