import type { APIRequestContext, Locator, Page, TestInfo } from "@playwright/test"
import { test, expect } from "./fixtures"
import { parseGroupPage } from "../../src/lib/api/categorization"
import { parseTransactions } from "../../src/lib/api/ledger"

type Workspace = { api: APIRequestContext; productionUrl: string; page: Page }
const routes = [
  ["overview", "Overview"],
  ["review", "Review"],
  ["transactions", "Transactions"],
  ["imports", "Imports"],
  ["rules", "Rules"],
  ["merchant-review", "Merchant identity evaluation"],
] as const
type Screen = (typeof routes)[number][0]
const ruleDescription = "Fictional accessibility grocery"
const reviewDescription = "Fictional keyboard cafe"
const longDescription = `Fictional Café 架空店舗 한글 ${"長い原文Évidence".repeat(14)}`
const originalNotes = `  Fictional original cell — 日本語 한국어 français\n${"UNBROKEN架空".repeat(35)}\n<script>fictional text only</script>\t  `
const mapping = {
  date: "Date", description: "Description", amount: "Amount",
  date_format: "%Y-%m-%d", expense_positive: false,
}

async function post(shell: Workspace, path: string, data: unknown) {
  const result = await shell.api.post(`${shell.productionUrl}${path}`, {
    headers: { Origin: shell.productionUrl }, data,
  })
  expect(result.ok(), await result.text()).toBe(true)
  return result.json()
}

// CSV quoting is deliberate: every cell, including newlines, is fictional and
// imported through the owned fixture API, never a user file or a live service.
async function seedTransactions(shell: Workspace) {
  const quote = (value: string) => `"${value.replaceAll('"', '""')}"`
  const source = [
    "Date,Description,Amount,Original extra 欄",
    ...[ruleDescription, reviewDescription, longDescription].map((description, index) =>
      ["2026-01-02", description, "-12.34", index === 2 ? originalNotes : "Fictional notes"]
        .map(quote).join(",")),
  ].join("\n")
  const preview = await post(shell, "/api/preview", {
    source, account: "Fictional accessibility account", mapping,
  }) as { token: string; rows: unknown[] }
  await post(shell, "/api/commit", {
    token: preview.token, selected: preview.rows.map((_, index) => index),
  })
  const response = await shell.api.get(`${shell.productionUrl}/api/transactions`)
  expect(response.ok()).toBe(true)
  return parseTransactions(await response.json())
}

async function categorize(shell: Workspace) {
  const job = await post(shell, "/api/categorization/start", { source: "ledger" }) as { id: string }
  await expect.poll(async () => {
    const result = await shell.api.get(
      `${shell.productionUrl}/api/categorization/job?id=${encodeURIComponent(job.id)}`,
    )
    expect(result.ok()).toBe(true)
    return (await result.json() as { status: string }).status
  }, { timeout: 20_000 }).toBe("complete")
}

async function seedScreens(shell: Workspace) {
  const rows = await seedTransactions(shell)
  await categorize(shell)
  const response = await shell.api.get(
    `${shell.productionUrl}/api/categorization/groups?source=ledger&status=pending&offset=0&limit=20`,
  )
  expect(response.ok()).toBe(true)
  const group = parseGroupPage(await response.json()).groups.find(item => item.description === ruleDescription)
  expect(group).toBeDefined()
  await post(shell, "/api/categorization/approve", {
    source: "ledger", learn: true, match_scope: "exact",
    selections: [{ group_id: group!.id, revision: group!.revision, kind: "expense", category: "Groceries" }],
  })
  return rows
}

async function structure(page: Page, title: string) {
  await expect(page.getByRole("main")).toHaveCount(1)
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1)
  await expect(page.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible()
  const duplicates = await page.locator("[id]").evaluateAll(elements => {
    const counts = new Map<string, number>()
    for (const element of elements) counts.set(element.id, (counts.get(element.id) ?? 0) + 1)
    return [...counts].filter(([, count]) => count > 1).map(([id]) => id)
  })
  expect(duplicates, `duplicate IDs on ${title}`).toEqual([])
}

async function noPageOverflow(page: Page, context: string) {
  const dimensions = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    viewport: window.innerWidth,
  }))
  // Soft layout assertions retain all six route artifacts for parent review.
  expect.soft(dimensions.document, `${context}: document width`).toBeLessThanOrEqual(dimensions.viewport + 1)
  expect.soft(dimensions.body, `${context}: body width`).toBeLessThanOrEqual(dimensions.viewport + 1)
}

async function originalEvidence(page: Page) {
  const editor = page.getByRole("region", { name: "Transaction editor", exact: true })
  await page.getByRole("button", { name: longDescription, exact: true }).press("Enter")
  await expect(editor).toBeVisible()
  const evidence = editor.getByRole("region", { name: "Imported transaction evidence", exact: true })
  await evidence.locator("summary").filter({ hasText: /^Original source row$/ }).press("Enter")
  const cell = evidence.locator("dd").filter({ hasText: "UNBROKEN架空" })
  await expect(cell).toBeVisible()
  expect(await cell.textContent()).toBe(originalNotes)
  await expect(cell).toHaveCSS("white-space", "pre-wrap")
  expect.soft(await cell.evaluate(element => element.scrollWidth <= element.clientWidth + 1),
    "long original source cell must wrap within its own width").toBe(true)
  await expect(evidence).toContainText("Original extra 欄")
  await expect(evidence).toContainText("%Y-%m-%d")
  await expect(evidence.locator("script")).toHaveCount(0)
}

async function ready(page: Page, screen: Screen) {
  if (screen === "overview") await expect(page.getByTestId("overview-total")).toBeVisible()
  if (screen === "review") await expect(page.getByRole("combobox", { name: "Category", exact: true })).toBeVisible()
  if (screen === "transactions") await originalEvidence(page)
  if (screen === "imports") await expect(page.getByLabel("Statement file", { exact: true })).toBeVisible()
  if (screen === "rules") await expect(page.getByRole("region", { name: "Saved rules", exact: true })).toContainText("Groceries")
  if (screen === "merchant-review") await expect(page.getByRole("heading", { name: "Merchant review is not configured", exact: true })).toBeVisible()
}

async function capture(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`)
  await page.screenshot({ path, fullPage: true, animations: "disabled" })
  await info.attach(name, { path, contentType: "image/png" })
}

// Screenshots are review artifacts, not golden snapshots or contrast verdicts.
for (const colorScheme of ["light", "dark"] as const) {
  for (const width of [1440, 320]) {
    test(`six production routes: headings, unique IDs and no page overflow at ${width}px in ${colorScheme}`, async ({ shell }, info) => {
      test.setTimeout(90_000)
      await seedScreens(shell)
      await shell.page.setViewportSize({ width, height: 900 })
      await shell.page.emulateMedia({ colorScheme, reducedMotion: "reduce" })
      for (const [screen, title] of routes) {
        await test.step(title, async () => {
          await shell.page.goto(`${shell.productionUrl}/#${screen}`)
          await ready(shell.page, screen)
          expect(await shell.page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true)
          expect(await shell.page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(colorScheme === "dark")
          await structure(shell.page, title)
          // Capture before the layout assertion so a failure still has evidence.
          await capture(shell.page, info, `${screen}-${colorScheme}-${width}`)
          await noPageOverflow(shell.page, `${title}, ${colorScheme}, ${width}px`)
        })
      }
    })
  }
}

test("six production routes reflow without page overflow at desktop CSS zoom 200%", async ({ shell }, info) => {
  test.setTimeout(90_000)
  await seedScreens(shell)
  await shell.page.setViewportSize({ width: 1440, height: 1000 })
  await shell.page.emulateMedia({ reducedMotion: "reduce" })
  for (const [screen, title] of routes) {
    await shell.page.goto(`${shell.productionUrl}/#${screen}`)
    // CSS zoom is a repeatable layout equivalent, not browser/OS zoom coverage.
    await shell.page.evaluate(() => { document.documentElement.style.zoom = "2" })
    await expect(shell.page.locator("html")).toHaveCSS("zoom", "2")
    await ready(shell.page, screen)
    await structure(shell.page, title)
    await capture(shell.page, info, `${screen}-css-zoom-200`)
    await noPageOverflow(shell.page, `${title}, CSS zoom 200%`)
  }
})

// Actual Tab traversal, not locator.focus(), measures reachability. A bounded
// loop gives a useful failing target instead of hanging on a focus trap.
async function tabTo(page: Page, target: Locator, limit = 100) {
  await expect(target).toBeVisible()
  for (let index = 0; index < limit; index += 1) {
    if (await target.evaluate(element => element === document.activeElement)) return
    await page.keyboard.press("Tab")
  }
  await expect(target, `not reachable within ${limit} Tab presses`).toBeFocused()
}

test("labelled navigation is keyboard reachable and mobile Sidebar Escape restores its trigger focus", async ({ shell }) => {
  test.setTimeout(90_000)
  const { page } = shell
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${shell.productionUrl}/#overview`)
  const skip = page.getByRole("link", { name: "Skip to content", exact: true })
  // The skip link intentionally appears only when keyboard focused.
  await page.keyboard.press("Tab")
  await expect(skip).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("heading", { level: 1, name: "Overview", exact: true })).toBeFocused()
  for (const [screen, title] of routes.slice(0, 5)) {
    const link = page.getByRole("link", { name: title, exact: true })
    await tabTo(page, link)
    await page.keyboard.press("Enter")
    await expect(link).toHaveAttribute("aria-current", "page")
    await expect(page).toHaveURL(new RegExp(`#${screen}$`))
  }
  await page.setViewportSize({ width: 320, height: 800 })
  const trigger = page.getByRole("button", { name: "Toggle navigation", exact: true })
  for (const [screen, title] of routes) {
    await tabTo(page, trigger)
    await page.keyboard.press("Enter")
    const dialog = page.getByRole("dialog", { name: "Sidebar", exact: true })
    await expect(dialog).toBeVisible()
    await expect(dialog).toHaveAccessibleDescription("Displays the mobile sidebar.")
    for (const direction of ["Tab", "Shift+Tab"]) {
      for (let index = 0; index < 12; index += 1) {
        await page.keyboard.press(direction)
        await expect.poll(() => dialog.evaluate(element => element.contains(document.activeElement))).toBe(true)
      }
    }
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(dialog).toBeVisible()
    if (screen === "merchant-review") {
      const developerTools = dialog.locator("summary").filter({ hasText: /^Developer tools$/ })
      if (!await dialog.getByRole("link", { name: title, exact: true }).isVisible()) {
        await tabTo(page, developerTools)
        await page.keyboard.press("Enter")
      }
    }
    await tabTo(page, dialog.getByRole("link", { name: title, exact: true }))
    await page.keyboard.press("Enter")
    await expect(dialog).toBeHidden()
    await expect(page.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`#${screen}$`))
  }
})

test("Review category selection and confirmation use keyboard and return focus to a queue control after removal", async ({ shell }) => {
  await shell.seedReviewTransactions([reviewDescription, "Fictional keyboard remaining grocery"])
  await categorize(shell)
  const { page } = shell
  await page.goto(`${shell.productionUrl}/#review`)
  const groupButton = page.locator('[aria-label="Review groups"] button').filter({ hasText: reviewDescription })
  await tabTo(page, groupButton)
  await page.keyboard.press("Enter")
  const category = page.getByRole("combobox", { name: "Category", exact: true })
  await tabTo(page, category)
  await page.keyboard.press("Enter")
  await expect(page.getByRole("option", { name: "Health", exact: true })).toBeVisible()
  await page.keyboard.press("Home")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(category).toContainText("Health")
  await expect(category).toBeFocused()
  const confirm = page.getByRole("button", { name: "Confirm this group", exact: true }).last()
  await tabTo(page, confirm)
  await page.keyboard.press("Enter")
  await expect(page.getByText(/1 directly confirmed/)).toBeVisible()
  await expect(groupButton).toHaveCount(0)
  const savedResponse = await shell.api.get(`${shell.productionUrl}/api/transactions`)
  const saved = parseTransactions(await savedResponse.json()).find(row => row.description === reviewDescription)
  expect(saved?.category).toBe("Health")
  // Do not repair focus in the test: losing it to body or leaving it on the
  // reused detail Confirm button is a real keyboard regression to report.
  await expect.poll(() => page.evaluate(() => {
    const active = document.activeElement
    return !!active && (
      !!active.closest('[aria-label="Review groups"]') ||
      !!active.closest('[aria-label="Queue filter"]') ||
      active.getAttribute("aria-label") === "Select ready suggestions on this page" ||
      active.textContent?.trim() === "Run local categorization"
    )
  }), { message: "confirmation must return meaningful focus to a queue control" }).toBe(true)
})

test("Transactions labelled fields and save are keyboard operable without pointer input", async ({ shell }) => {
  const rows = await seedTransactions(shell)
  const row = rows.find(item => item.description === longDescription)!
  const { page } = shell
  await page.goto(`${shell.productionUrl}/#transactions`)
  const select = page.getByTestId(`transaction-row-${row.id}`).getByRole("button", { name: row.description, exact: true })
  await tabTo(page, select)
  await page.keyboard.press("Enter")
  const editor = page.getByRole("region", { name: "Transaction editor", exact: true })
  const type = editor.getByRole("combobox", { name: "Transaction type", exact: true })
  await tabTo(page, type)
  await page.keyboard.press("Home")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Tab")
  await expect(type).toHaveValue("expense")
  const category = editor.getByRole("textbox", { name: "Category", exact: true })
  await tabTo(page, category)
  await page.keyboard.press("ControlOrMeta+A")
  await page.keyboard.type("Fictional keyboard category")
  const irregular = editor.getByRole("checkbox", { name: "Irregular expense", exact: true })
  await tabTo(page, irregular)
  await page.keyboard.press("Space")
  await expect(irregular).toBeChecked()
  const group = editor.getByRole("textbox", { name: "Group", exact: true })
  await tabTo(page, group)
  await page.keyboard.type("Fictional keyboard group")
  await tabTo(page, editor.getByRole("button", { name: "Save transaction", exact: true }))
  await page.keyboard.press("Enter")
  await expect(editor.getByRole("status", { name: "Transaction save status" })).toContainText("Transaction saved.")
  const response = await shell.api.get(`${shell.productionUrl}/api/transactions`)
  expect(parseTransactions(await response.json()).find(item => item.id === row.id)).toMatchObject({
    kind: "expense", category: "Fictional keyboard category", irregular: true,
    group_name: "Fictional keyboard group", amount_cents: row.amount_cents,
  })
})
