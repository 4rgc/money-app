import type { APIRequestContext, Page } from "@playwright/test"
import { writeFile } from "node:fs/promises"
import { test, expect } from "./fixtures"
import { lifecycleContrast } from "./lifecycle-contrast"
import {
  parseGroupPage,
  parseRules,
  type CategorizationRule,
  type Source,
} from "../../src/lib/api/categorization"

// Every request uses the fixture's ephemeral productionUrl, never a user server.
type Workspace = { api: APIRequestContext; productionUrl: string; page: Page }
const anchor = "Fictional NorthstarHoldings"
const branch = `${anchor} southbranch`

async function post(shell: Workspace, path: string, data: unknown) {
  const response = await shell.api.post(`${shell.productionUrl}${path}`, {
    headers: { Origin: shell.productionUrl },
    data,
  })
  expect(response.ok(), await response.text()).toBe(true)
  return response.json()
}

async function rules(shell: Workspace, source: Source = "ledger") {
  const response = await shell.api.get(`${shell.productionUrl}/api/categorization/rules?source=${source}`)
  expect(response.ok()).toBe(true)
  return parseRules(await response.json()).rules
}

async function groups(shell: Workspace, source: Source = "ledger", status = "all") {
  const response = await shell.api.get(
    `${shell.productionUrl}/api/categorization/groups?source=${source}&status=${status}&offset=0&limit=100`,
  )
  expect(response.ok()).toBe(true)
  return parseGroupPage(await response.json())
}

type Transaction = {
  id: number
  description: string
  category: string
  amount_cents: number
  classification_status: string
}

async function transactions(shell: Workspace): Promise<Transaction[]> {
  const response = await shell.api.get(`${shell.productionUrl}/api/transactions`)
  expect(response.ok()).toBe(true)
  const rows = await response.json() as Transaction[]
  return rows.sort((left, right) => left.id - right.id)
}

async function categorize(shell: Workspace, source: Source = "ledger") {
  const started = await post(shell, "/api/categorization/start", { source }) as { id: string }
  await expect.poll(async () => {
    const response = await shell.api.get(
      `${shell.productionUrl}/api/categorization/job?id=${encodeURIComponent(started.id)}`,
    )
    return (await response.json() as { status: string }).status
  }, { timeout: 20_000 }).toBe("complete")
}

function importer(shell: Workspace) {
  let batch = 0
  return async (descriptions: string[]) => {
    batch += 1
    const csv = [
      "Date,Description,Amount",
      ...descriptions.map((description, index) =>
        `2026-${String(batch).padStart(2, "0")}-${String(index + 1).padStart(2, "0")},"${description.replaceAll('"', '""')}",-12.00`),
    ].join("\n")
    const preview = await post(shell, "/api/preview", {
      source: csv,
      account: "Fictional rules account",
      mapping: {
        date: "Date", description: "Description", amount: "Amount",
        date_format: "%Y-%m-%d", expense_positive: false,
      },
    }) as { token: string; rows: unknown[] }
    await post(shell, "/api/commit", {
      token: preview.token,
      selected: preview.rows.map((_, index) => index),
    })
  }
}

async function approve(shell: Workspace, descriptions: string[], source: Source = "ledger") {
  const pending = await groups(shell, source, "pending")
  const selected = descriptions.map((description) => {
    const group = pending.groups.find((item) => item.description === description)
    expect(group, `Missing fictional proposal ${description}`).toBeDefined()
    return {
      group_id: group!.id, revision: group!.revision,
      ...(source === "ledger" ? { kind: "expense" } : {}),
      category: "Groceries",
    }
  })
  await post(shell, "/api/categorization/approve", {
    source, learn: true, match_scope: "exact", selections: selected,
  })
}

async function seed(shell: Workspace, descriptions = [anchor]) {
  const add = importer(shell)
  await add(descriptions)
  await categorize(shell)
  await approve(shell, descriptions)
  const saved = await rules(shell)
  expect(saved.length).toBeGreaterThan(0)
  return { add, saved }
}

async function choose(page: Page, label: string, option: string) {
  await page.getByRole("combobox", { name: label, exact: true }).click()
  await page.getByRole("option", { name: option, exact: true }).click()
}

function ruleButton(page: Page, rule: CategorizationRule) {
  // Contract: the list button includes the persisted core, not a guessed display name.
  return page.getByRole("button", { name: new RegExp(rule.core.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") }).first()
}

async function openRule(shell: Workspace, rule: CategorizationRule) {
  await shell.page.goto(`${shell.productionUrl}/#rules`)
  await ruleButton(shell.page, rule).click()
}

test("rule lifecycle: distinct provenance and matches, retained source, cancel and explicit category deletion", async ({ shell }) => {
  const { add, saved } = await seed(shell)
  await add([anchor])
  await openRule(shell, saved[0])
  const panel = shell.page.getByRole("region", { name: "Category rule transactions and deletion", exact: true })
  await expect(panel.getByRole("status")).toContainText("1 transactions in this view")
  await expect(panel.getByText("-$12.00", { exact: true })).toBeVisible()
  await panel.getByText("Original source row", { exact: true }).click()
  await expect(panel.getByText(/Unchanged original cells/)).toBeVisible()
  await panel.getByRole("button", { name: "Matches current scope", exact: true }).click()
  await expect(panel.getByRole("status")).toContainText("2 transactions in this view")
  await expect(panel.getByText("Protected manual or linked decision.")).toBeVisible()
  await panel.getByRole("button", { name: "Preview rule deletion", exact: true }).click()
  await expect(panel.getByText(/Deletion preview: 0 pending, 1 derived, 1 protected/)).toBeVisible()
  await expect(panel.getByRole("button", { name: "Delete rule", exact: true })).toBeDisabled()
  await panel.getByRole("button", { name: "Cancel deletion", exact: true }).click()
  await expect(panel.getByRole("button", { name: "Preview rule deletion", exact: true })).toBeFocused()
  expect(await rules(shell)).toHaveLength(1)
  await panel.getByRole("button", { name: "Preview rule deletion", exact: true }).click()
  await panel.getByRole("checkbox").check()
  await panel.getByRole("button", { name: "Delete rule", exact: true }).click()
  await expect(shell.page.getByLabel("Rule deletion status", { exact: true })).toContainText("Rule deleted")
  expect(await rules(shell)).toHaveLength(0)
  await expect(shell.page.getByRole("heading", { name: "Saved category rules", exact: true })).toBeFocused()
  const rows = await transactions(shell)
  expect(rows.map(row => row.category)).toEqual(["Groceries", "Uncategorized"])
})

test("rule lifecycle: type deletion lost reply stays locked across routes until exact receipt recovery", async ({ shell }, info) => {
  await seed(shell)
  await shell.page.goto(`${shell.productionUrl}/#rules`)
  const typePanel = shell.page.getByRole("region", { name: "Type rule transactions and deletion", exact: true })
  await typePanel.getByRole("button", { name: "Preview rule deletion", exact: true }).click()
  await typePanel.getByRole("checkbox").check()
  let writes = 0
  await shell.page.route("**/api/transaction-type-rules/update", async route => {
    writes++
    const saved = await route.fetch()
    expect(saved.ok()).toBe(true)
    await route.abort("failed")
  })
  await typePanel.getByRole("button", { name: "Delete rule", exact: true }).click()
  await expect(shell.page.getByLabel("Rule deletion status", { exact: true })).toContainText("outcome unknown")
  for (const colorScheme of ["light", "dark"] as const) {
    await shell.page.emulateMedia({ colorScheme })
    const path = info.outputPath(`rule-recovery-${colorScheme}-contrast.json`)
    await writeFile(path, JSON.stringify(await lifecycleContrast(shell.page.getByLabel("Rule deletion status", { exact: true })), null, 2))
    await info.attach(`Rule recovery ${colorScheme}`, { path, contentType: "application/json" })
  }
  await expect(shell.page.getByRole("button", { name: "Change category", exact: true })).toBeDisabled()
  await shell.page.getByRole("link", { name: "Overview", exact: true }).first().click()
  await shell.page.getByRole("link", { name: "Rules", exact: true }).first().click()
  await expect(shell.page.getByLabel("Rule deletion status", { exact: true })).toContainText("outcome unknown")
  await shell.page.getByRole("button", { name: "Check exact deletion operation", exact: true }).click()
  await expect(shell.page.getByLabel("Rule deletion status", { exact: true })).toContainText("Rule deleted")
  await expect(shell.page.getByRole("heading", { name: "Saved transaction type rules", exact: true })).toBeFocused()
  expect(writes).toBe(1)
  expect(await rules(shell)).toHaveLength(1)
})

test("rule lifecycle: stale deletion and inspection cannot overwrite another tab's manual correction", async ({ shell }) => {
  const { add, saved } = await seed(shell)
  await add([anchor])
  await openRule(shell, saved[0])
  const panel = shell.page.getByRole("region", { name: "Category rule transactions and deletion", exact: true })
  await panel.getByRole("button", { name: "Preview rule deletion", exact: true }).click()
  await panel.getByRole("checkbox").check()
  const all = await shell.api.get(`${shell.productionUrl}/api/transactions`)
  const row = (await all.json()).sort((left: { id: number }, right: { id: number }) => left.id - right.id).at(-1)
  await post(shell, "/api/update", { id: row.id,
    expected: { kind: row.kind, category: row.category, irregular: row.irregular, group_name: row.group_name },
    expected_review_version: row.review_version,
    changes: { kind: "expense", category: "Health", irregular: false, group_name: "" } })
  await panel.getByRole("button", { name: "Delete rule", exact: true }).click()
  await expect(shell.page.getByLabel("Rule deletion status", { exact: true })).toContainText("not accepted")
  expect(await rules(shell)).toHaveLength(1)
  expect((await transactions(shell)).at(-1)?.category).toBe("Health")
  await panel.getByRole("button", { name: "Matches current scope", exact: true }).click()
  await expect(panel.getByRole("status")).toContainText("2 protected matches")
})

test("rule lifecycle: a verified absent deletion permits only a fresh explicit attempt", async ({ shell }) => {
  const { saved } = await seed(shell)
  await openRule(shell, saved[0])
  const panel = shell.page.getByRole("region", { name: "Category rule transactions and deletion", exact: true })
  await panel.getByRole("button", { name: "Preview rule deletion", exact: true }).click()
  await panel.getByRole("checkbox").check()
  let writes = 0
  await shell.page.route("**/api/categorization/rules/update", route => { writes++; return route.abort("failed") })
  await panel.getByRole("button", { name: "Delete rule", exact: true }).click()
  await expect(shell.page.getByLabel("Rule deletion status", { exact: true })).toContainText("outcome unknown")
  await shell.page.getByRole("button", { name: "Check exact deletion operation", exact: true }).click()
  await expect(shell.page.getByLabel("Rule deletion status", { exact: true })).toContainText("was not saved")
  await expect(panel.getByRole("button", { name: "Delete rule", exact: true })).toHaveCount(0)
  expect(await rules(shell)).toHaveLength(1)
  expect(writes).toBe(1)
})

test("rule lifecycle: rule/view/page context survives navigation without losing unrelated corrections", async ({ shell }) => {
  const { add, saved } = await seed(shell, [anchor, "Fictional separate market"])
  const rule = saved.find(rule => rule.core.includes("northstar"))!
  await add(Array.from({ length: 23 }, () => anchor))
  await openRule(shell, rule)
  await editCategory(shell.page, "Health")
  const panel = shell.page.getByRole("region", { name: "Category rule transactions and deletion", exact: true })
  await panel.getByRole("button", { name: "Next evidence page", exact: true }).click()
  await expect(panel.getByText("Page 2", { exact: true })).toBeVisible()
  await shell.page.getByRole("link", { name: "Overview", exact: true }).first().click()
  await shell.page.getByRole("link", { name: "Rules", exact: true }).first().click()
  await expect(panel.getByText("Page 2", { exact: true })).toBeVisible()
  await expect(shell.page.getByRole("combobox", { name: "New category", exact: true })).toContainText("Health")
  expect(await rules(shell)).toHaveLength(2)
})

for (const colorScheme of ["light", "dark"] as const) {
  for (const layout of [{ width: 320, zoom: 1 }, { width: 768, zoom: 1 }, { width: 1440, zoom: 1 }, { width: 768, zoom: 2 }]) {
    test(`rule lifecycle: keyboard cancellation, targets and reflow ${colorScheme} ${layout.width} zoom ${layout.zoom}`, async ({ shell }, info) => {
      const { add, saved } = await seed(shell)
      await add([anchor])
      await shell.page.setViewportSize({ width: layout.width, height: 1000 })
      await shell.page.emulateMedia({ colorScheme, reducedMotion: "reduce" })
      await openRule(shell, saved[0])
      await shell.page.evaluate(zoom => { document.documentElement.style.zoom = String(zoom) }, layout.zoom)
      const panel = shell.page.getByRole("region", { name: "Category rule transactions and deletion", exact: true })
      const preview = panel.getByRole("button", { name: "Preview rule deletion", exact: true })
      await preview.focus(); await shell.page.keyboard.press("Enter")
      await expect(panel.getByRole("checkbox")).toBeVisible()
      await panel.getByRole("checkbox").focus()
      await shell.page.keyboard.press("Space")
      await shell.page.keyboard.press("Tab")
      await expect(panel.getByRole("button", { name: "Delete rule", exact: true })).toBeFocused()
      await shell.page.keyboard.press("Tab")
      await shell.page.keyboard.press("Enter")
      await expect(preview).toBeFocused()
      expect(await shell.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
      for (const bounds of await panel.locator("button,summary,label").evaluateAll(elements => elements
        .filter(element => element.getClientRects().length)
        .map(element => {
          const rect = element.getBoundingClientRect(), scale = Number(getComputedStyle(document.documentElement).zoom) || 1
          return { name: element.textContent, height: rect.height / scale, width: rect.width / scale }
        }))) {
        expect(bounds.height, `${bounds.name}: target height`).toBeGreaterThanOrEqual(43.5)
        expect(bounds.width, `${bounds.name}: target width`).toBeGreaterThanOrEqual(43.5)
      }
      await panel.getByRole("button", { name: "Matches current scope", exact: true }).click()
      await expect(panel.getByRole("status")).toContainText("2 transactions")
      await preview.click()
      await panel.getByRole("checkbox").check()
      const contrastPath = info.outputPath("rule-lifecycle-contrast.json")
      await writeFile(contrastPath, JSON.stringify(await lifecycleContrast(panel), null, 2))
      await info.attach("Measured rule lifecycle contrast", { path: contrastPath, contentType: "application/json" })
      const path = info.outputPath(`rules-${colorScheme}-${layout.width}-zoom-${layout.zoom}.png`)
      await shell.page.screenshot({ path, fullPage: true, animations: "disabled" })
      await info.attach("Fictional rule lifecycle", { path, contentType: "image/png" })
    })
  }
}

async function editCategory(page: Page, category = "Health") {
  await page.getByRole("button", { name: "Change category", exact: true }).click()
  await choose(page, "New category", category)
}

async function preview(page: Page) {
  const response = page.waitForResponse((item) =>
    item.url().endsWith("/api/categorization/rules/preview") && item.request().method() === "POST")
  await page.getByRole("button", { name: "Review change", exact: true }).click()
  const result = await response
  expect(result.ok(), await result.text()).toBe(true)
  const impact = await result.json() as {
    affected_pending: number; affected_automatic: number; protected_manual: number
  }
  const panel = page.getByRole("region", { name: "Review change", exact: true })
  await expect(panel.getByRole("heading", { name: "Review change", exact: true })).toBeVisible()
  // The prose can change, but all authoritative impact counts must be disclosed.
  await expect(panel).toContainText(new RegExp(`pending[^\\d]*${impact.affected_pending}|${impact.affected_pending}[^\\d]*pending`, "i"))
  await expect(panel).toContainText(new RegExp(`automatic[^\\d]*${impact.affected_automatic}|${impact.affected_automatic}[^\\d]*automatic`, "i"))
  await expect(panel).toContainText(new RegExp(`protected[^\\d]*${impact.protected_manual}|${impact.protected_manual}[^\\d]*protected`, "i"))
  return impact
}

async function apply(shell: Workspace, id: number, revision: number, source: Source = "ledger") {
  await shell.page.getByRole("button", { name: "Apply change", exact: true }).click()
  await expect.poll(async () => (await rules(shell, source)).find((rule) => rule.id === id)?.revision)
    .toBe(revision + 1)
}

function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release }
}

test("search filters all saved evidence without changing the selected draft or preview", async ({ shell }) => {
  const { page } = shell
  const { saved } = await seed(shell, [anchor, "Fictional Maple Cinema"])
  const first = saved.find(rule => rule.core.includes("northstar"))!
  await openRule(shell, first)
  await editCategory(page, "Health")
  await preview(page)
  let writes = 0
  page.on("request", request => { if (request.method() === "POST") writes++ })
  const list = page.getByRole("region", { name: "Saved rules", exact: true })
  const search = page.getByRole("searchbox", { name: "Search rules", exact: true })
  await search.fill("ｎｏｒｔｈｓｔａｒｈｏｌｄｉｎｇｓ groceries")
  await expect(list.getByRole("listitem")).toHaveCount(1)
  await search.fill("fictional rules account")
  await expect(list.getByRole("listitem")).toHaveCount(2)
  await search.fill("nothing matches")
  await expect(list.getByRole("listitem")).toHaveCount(0)
  await expect(list.getByText(/No matching rules/)).toBeVisible()
  await expect(page.getByRole("region", { name: "Rule details", exact: true })).toContainText(first.core)
  await expect(page.getByRole("combobox", { name: "New category", exact: true })).toContainText("Health")
  await expect(page.getByRole("button", { name: "Apply change", exact: true })).toBeEnabled()
  await page.getByRole("link", { name: "Transactions", exact: true }).click()
  await page.getByRole("link", { name: "Rules", exact: true }).click()
  await expect(search).toHaveValue("nothing matches")
  await expect(page.getByRole("combobox", { name: "New category", exact: true })).toContainText("Health")
  const clear = page.getByRole("button", { name: "Clear search", exact: true })
  await clear.focus(); await clear.press("Enter")
  await expect(search).toBeFocused()
  await expect(list.getByRole("listitem")).toHaveCount(2)
  expect(writes).toBe(0)
  expect(await rules(shell)).toEqual(saved)
})

for (const colorScheme of ["light", "dark"] as const) {
  test(`rule search is keyboard operable and fits narrow layouts in ${colorScheme}`, async ({ shell }) => {
    await seed(shell)
    const { page } = shell
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" })
    await page.goto(`${shell.productionUrl}/#rules`)
    const search = page.getByRole("searchbox", { name: "Search rules", exact: true })
    await search.fill("nothing matches")
    for (const width of [320, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      for (const control of [search, page.getByRole("button", { name: "Clear search", exact: true })]) {
        const bounds = await control.boundingBox()
        expect(bounds!.height).toBeGreaterThanOrEqual(44)
        expect(bounds!.width).toBeGreaterThanOrEqual(44)
      }
    }
    await search.focus()
    await search.press("Tab")
    const clear = page.getByRole("button", { name: "Clear search", exact: true })
    await expect(clear).toBeFocused()
    await clear.evaluate(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    })
    const contrast = await search.evaluate(input => {
      const canvas = document.createElement("canvas")
      canvas.width = canvas.height = 1
      const context = canvas.getContext("2d", { willReadFrequently: true })!
      const color = (value: string) => {
        context.clearRect(0, 0, 1, 1); context.fillStyle = value; context.fillRect(0, 0, 1, 1)
        const data = context.getImageData(0, 0, 1, 1).data
        return [data[0], data[1], data[2], data[3] / 255]
      }
      const blend = (front: number[], back: number[]) => front.slice(0, 3).map((value, index) => value * front[3] + back[index] * (1 - front[3]))
      const background = (element: Element) => {
        const parents: Element[] = []
        for (let item: Element | null = element; item; item = item.parentElement) parents.unshift(item)
        return parents.reduce((back, item) => blend(color(getComputedStyle(item).backgroundColor), back), [255, 255, 255])
      }
      const luminance = (rgb: number[]) => rgb.map(value => {
        const channel = value / 255
        return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4
      }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0)
      const ratio = (a: number[], b: number[]) => {
        const first = luminance(a), second = luminance(b)
        return (Math.max(first, second) + .05) / (Math.min(first, second) + .05)
      }
      const clear = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "Clear search")!
      return [input, clear].map(element => {
        const style = getComputedStyle(element), back = background(element)
        return { text: ratio(blend(color(style.color), back), back),
          border: ratio(blend(color(style.borderColor), back), back),
          focus: element === document.activeElement && element.matches(":focus-visible")
            ? ratio(blend(color(style.outlineColor), back), back) : null }
      })
    })
    for (const evidence of contrast) {
      expect(evidence.text).toBeGreaterThanOrEqual(4.5)
      expect(evidence.border).toBeGreaterThanOrEqual(3)
      if (evidence.focus !== null) expect(evidence.focus).toBeGreaterThanOrEqual(3)
    }
    await page.setViewportSize({ width: 768, height: 900 })
    await page.evaluate(() => { document.documentElement.style.zoom = "2"; window.scrollTo(0, 0) })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const image = test.info().outputPath(`fictional-rule-search-${colorScheme}.png`)
    await page.screenshot({ path: image, fullPage: true })
    await clear.press("Enter")
    await expect(search).toBeFocused()
    await expect(search).toHaveValue("")
    await expect(page.getByRole("region", { name: "Saved rules", exact: true }).getByRole("listitem")).toHaveCount(1)
  })
}

test("category correction discloses persisted impacts and preserves manually confirmed history", async ({ shell }) => {
  const { add, saved: [rule] } = await seed(shell)
  await add([anchor])
  await categorize(shell)
  const before = await transactions(shell)
  expect(before.map((row) => row.category)).toEqual(["Groceries", "Groceries"])
  await openRule(shell, rule)
  await editCategory(shell.page)
  const impact = await preview(shell.page)
  expect(impact).toMatchObject({ affected_automatic: 1, protected_manual: 1 })
  expect((await rules(shell))[0].category).toBe("Groceries")
  await apply(shell, rule.id, rule.revision)
  expect((await rules(shell))[0]).toMatchObject({
    category: "Health", active: 1, match_scope: "exact",
  })
  const after = await transactions(shell)
  expect(after.find((row) => row.id === before[0].id)?.category).toBe("Groceries")
  expect(after.find((row) => row.id === before[1].id)?.category).toBe("Health")
  expect(after.map((row) => row.amount_cents)).toEqual(before.map((row) => row.amount_cents))
  await shell.page.reload()
  await ruleButton(shell.page, (await rules(shell))[0]).click()
  await expect(shell.page.getByText("Health", { exact: true }).first()).toBeVisible()
})

test("scope is a separate opt-in operation and narrowing reopens only automatically derived branches", async ({ shell }) => {
  const { add, saved: [rule] } = await seed(shell)
  await add([branch])
  await categorize(shell)
  expect((await transactions(shell)).find((row) => row.description === branch)?.category).toBe("Uncategorized")
  await openRule(shell, rule)
  await shell.page.getByRole("button", { name: "Change reuse scope", exact: true }).click()
  await choose(shell.page, "Reuse scope", "Explicit whole-token branches")
  expect((await preview(shell.page)).affected_pending).toBe(1)
  await apply(shell, rule.id, rule.revision)
  let saved = (await rules(shell))[0]
  expect(saved).toMatchObject({ match_scope: "branches", category: "Groceries", active: 1 })
  expect((await transactions(shell)).find((row) => row.description === branch)?.category).toBe("Groceries")
  await shell.page.getByRole("button", { name: "Change reuse scope", exact: true }).click()
  await choose(shell.page, "Reuse scope", "Exact matching")
  expect(await preview(shell.page)).toMatchObject({ affected_automatic: 1, protected_manual: 1 })
  await apply(shell, saved.id, saved.revision)
  saved = (await rules(shell))[0]
  expect(saved.match_scope).toBe("exact")
  expect((await transactions(shell)).find((row) => row.description === anchor)?.category).toBe("Groceries")
  expect((await transactions(shell)).find((row) => row.description === branch)).toMatchObject({
    category: "Uncategorized", classification_status: "review",
  })
  expect((await groups(shell, "ledger", "pending")).groups.map((group) => group.description)).toContain(branch)
})

test("pause previews history separately and stops reuse without overwriting manual decisions", async ({ shell }) => {
  const { add, saved: [rule] } = await seed(shell)
  await add([anchor])
  await categorize(shell)
  await openRule(shell, rule)
  await shell.page.getByRole("button", { name: "Pause rule", exact: true }).click()
  expect(await preview(shell.page)).toMatchObject({ affected_automatic: 1, protected_manual: 1 })
  await apply(shell, rule.id, rule.revision)
  expect((await rules(shell))[0]).toMatchObject({ active: 0, category: "Groceries", match_scope: "exact" })
  const rows = await transactions(shell)
  expect(rows[0].category).toBe("Groceries")
  expect(rows[1]).toMatchObject({ category: "Uncategorized", classification_status: "review" })
  await add([anchor])
  await categorize(shell)
  expect((await transactions(shell)).at(-1)?.category).toBe("Uncategorized")
})

test("individual description removal reopens its derived history but preserves its sibling alias", async ({ shell }) => {
  // Known parser aliases are fictional fixture records, not financial imports.
  const { add, saved } = await seed(shell, ["PRESTO PAYMENT", "PRESTO AUTOPAY"])
  const rule = saved.find((item) => item.aliases.length === 2)!
  expect(rule).toBeDefined()
  await add(["PRESTO PAYMENT", "PRESTO AUTOPAY"])
  await categorize(shell)
  const before = await transactions(shell)
  await openRule(shell, rule)
  await shell.page.getByRole("button", { name: "Remove description PRESTO PAYMENT", exact: true }).click()
  expect(await preview(shell.page)).toMatchObject({ affected_automatic: 1, protected_manual: 1 })
  await apply(shell, rule.id, rule.revision)
  const savedRule = (await rules(shell)).find((item) => item.id === rule.id)!
  expect(savedRule).toMatchObject({ active: 1, category: "Groceries", match_scope: "exact" })
  expect(savedRule.aliases.find((alias) => alias.description === "PRESTO PAYMENT")?.active).toBe(0)
  const after = await transactions(shell)
  expect(after.find((row) => row.id === before[0].id)?.category).toBe("Groceries")
  expect(after.find((row) => row.id === before[1].id)?.category).toBe("Groceries")
  expect(after.find((row) => row.id === before[2].id)?.category).toBe("Uncategorized")
  expect(after.find((row) => row.id === before[3].id)?.category).toBe("Groceries")
  await add(["PRESTO PAYMENT"])
  await categorize(shell)
  expect((await transactions(shell)).at(-1)?.category).toBe("Uncategorized")
})

test("cancel discards the preview without persisting any operation", async ({ shell }) => {
  const { saved: [rule] } = await seed(shell)
  await openRule(shell, rule)
  await editCategory(shell.page)
  await preview(shell.page)
  let writes = 0
  shell.page.on("request", (request) => {
    if (request.url().endsWith("/api/categorization/rules/update")) writes += 1
  })
  await shell.page.getByRole("button", { name: "Cancel change", exact: true }).click()
  await expect(shell.page.getByRole("region", { name: "Review change", exact: true })).toHaveCount(0)
  expect((await rules(shell))[0]).toEqual(rule)
  expect(writes).toBe(0)
})

test.describe("hash-bound fictional prepared rules", () => {
  test.use({ sampleDescriptions: [anchor, branch] })

  test("rule lifecycle: sample inspection and deletion stay isolated from identical ledger rules", async ({ shell }) => {
    const { saved: [ledgerRule] } = await seed(shell)
    await categorize(shell, "samples")
    await approve(shell, [anchor], "samples")
    const [sampleRule] = await rules(shell, "samples")
    const before = await transactions(shell)
    await shell.page.goto(`${shell.productionUrl}/#rules`)
    await choose(shell.page, "Rule source", "Prepared samples")
    await ruleButton(shell.page, sampleRule).click()
    const panel = shell.page.getByRole("region", { name: "Category rule transactions and deletion", exact: true })
    await expect(panel.getByText(/not imported purchases/)).toBeVisible()
    await expect(panel.getByText("No recorded current applications for this rule.")).toBeVisible()
    await panel.getByRole("button", { name: "Matches current scope", exact: true }).click()
    await expect(panel.getByText(/Sample evidence: sample-/)).toBeVisible()
    await expect(panel.getByText("Original source row", { exact: true })).toHaveCount(0)
    await panel.getByRole("button", { name: "Preview rule deletion", exact: true }).click()
    await panel.getByRole("checkbox").check()
    await panel.getByRole("button", { name: "Delete rule", exact: true }).click()
    await expect(shell.page.getByLabel("Rule deletion status", { exact: true })).toContainText("Rule deleted")
    expect(await rules(shell, "samples")).toHaveLength(0)
    expect(await rules(shell)).toEqual([ledgerRule])
    expect(await transactions(shell)).toEqual(before)
  })

  test("search is retained separately for ledger and sample workspaces", async ({ shell }) => {
    await seed(shell)
    await categorize(shell, "samples")
    await approve(shell, [anchor], "samples")
    const { page } = shell
    await page.goto(`${shell.productionUrl}/#rules`)
    const search = page.getByRole("searchbox", { name: "Search rules", exact: true })
    await search.fill("ledger query")
    await choose(page, "Rule source", "Prepared samples")
    await expect(search).toHaveValue("")
    await search.fill("sample query")
    await choose(page, "Rule source", "Ledger")
    await expect(search).toHaveValue("ledger query")
    await choose(page, "Rule source", "Prepared samples")
    await expect(search).toHaveValue("sample query")
  })

  test("sample scope changes are isolated from an identical ledger rule and keep their source hash", async ({ shell }) => {
    const { saved: [ledgerRule] } = await seed(shell)
    await categorize(shell, "samples")
    await approve(shell, [anchor], "samples")
    const [sampleRule] = await rules(shell, "samples")
    expect(sampleRule.source_hash).toMatch(/^[a-f0-9]{64}$/)
    await shell.page.goto(`${shell.productionUrl}/#rules`)
    await choose(shell.page, "Rule source", "Prepared samples")
    await ruleButton(shell.page, sampleRule).click()
    await shell.page.getByRole("button", { name: "Change reuse scope", exact: true }).click()
    await choose(shell.page, "Reuse scope", "Explicit whole-token branches")
    expect((await preview(shell.page)).affected_pending).toBe(1)
    await apply(shell, sampleRule.id, sampleRule.revision, "samples")
    expect((await rules(shell, "samples"))[0]).toMatchObject({
      source: "samples", source_hash: sampleRule.source_hash, match_scope: "branches",
    })
    expect((await rules(shell))[0]).toEqual(ledgerRule)
    expect((await transactions(shell))).toHaveLength(1)
    expect((await groups(shell, "samples")).groups.find((group) => group.description === branch)?.status).toBe("approved")
    await shell.page.reload()
    await choose(shell.page, "Rule source", "Prepared samples")
    await ruleButton(shell.page, sampleRule).click()
    await expect(shell.page.getByText("Explicit whole-token branches", { exact: true }).first()).toBeVisible()
  })

  test("a sample fingerprint change after preview prevents submitting its old hash-bound correction", async ({ shell }) => {
    await categorize(shell, "samples")
    await approve(shell, [anchor], "samples")
    const [rule] = await rules(shell, "samples")
    await shell.page.goto(`${shell.productionUrl}/#rules`)
    await choose(shell.page, "Rule source", "Prepared samples")
    await ruleButton(shell.page, rule).click()
    await editCategory(shell.page)
    await preview(shell.page)
    let writes = 0
    shell.page.on("request", (request) => {
      if (request.url().endsWith("/api/categorization/rules/update")) writes += 1
    })
    // Simulate a replaced source's metadata at the read boundary; no fixture file
    // is edited, and the real persisted rule remains attached to its original hash.
    await shell.page.route("**/api/categorization/info", async (route) => {
      const response = await route.fetch()
      const info = await response.json() as { sources: { samples: { source_hash: string } } }
      info.sources.samples.source_hash = rule.source_hash === "f".repeat(64) ? "e".repeat(64) : "f".repeat(64)
      await route.fulfill({ response, json: info })
    })
    await shell.page.getByRole("button", { name: "Apply change", exact: true }).click()
    await expect(shell.page.getByText(/sample source changed or cannot be verified/i)).toBeVisible()
    expect((await rules(shell, "samples"))[0]).toEqual(rule)
    expect(await transactions(shell)).toEqual([])
    expect(await rules(shell)).toEqual([])
    expect(writes).toBe(0)
  })

  for (const invalidation of ["input", "rule", "source"] as const) {
    test(`a delayed persisted preview cannot enable apply after ${invalidation} changes`, async ({ shell }) => {
      const { saved } = await seed(shell, [anchor, "Fictional Independent Market"])
      const rule = saved.find((item) => item.aliases.some((alias) => alias.description === anchor))!
      await openRule(shell, rule)
      await editCategory(shell.page)
      const reached = gate()
      const held = gate()
      const delivered = gate()
      await shell.page.route("**/api/categorization/rules/preview", async (route) => {
        const response = await route.fetch()
        reached.release()
        await held.promise
        await route.fulfill({ response })
        delivered.release()
      })
      const completed = shell.page.waitForResponse((response) =>
        response.url().endsWith("/api/categorization/rules/preview"))
      await shell.page.getByRole("button", { name: "Review change", exact: true }).click()
      await reached.promise
      if (invalidation === "input") await choose(shell.page, "New category", "Home")
      if (invalidation === "rule") await ruleButton(shell.page, saved.find((item) => item.id !== rule.id)!).click()
      if (invalidation === "source") await choose(shell.page, "Rule source", "Prepared samples")
      held.release()
      await delivered.promise
      await (await completed).finished()
      // A rendering checkpoint, not a time-based sleep: exercise rejection after
      // the old response has actually reached the browser and React can render.
      await shell.page.evaluate(() => new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      }))
      await expect(shell.page.getByRole("button", { name: "Reload rules", exact: true })).toBeEnabled()
      await expect(shell.page.getByRole("button", { name: "Apply change", exact: true })).toHaveCount(0)
      expect((await rules(shell)).find((item) => item.id === rule.id)).toEqual(rule)
    })
  }
})

test("cross-tab correction invalidates an old preview through rule revision CAS", async ({ shell }) => {
  const { saved: [rule] } = await seed(shell)
  await openRule(shell, rule)
  await editCategory(shell.page)
  await preview(shell.page)
  const other = await shell.page.context().newPage()
  await other.goto(`${shell.productionUrl}/#rules`)
  await ruleButton(other, rule).click()
  await editCategory(other, "Home")
  await preview(other)
  await other.getByRole("button", { name: "Apply change", exact: true }).click()
  await expect.poll(async () => (await rules(shell))[0].revision).toBe(rule.revision + 1)
  const conflict = shell.page.waitForResponse((response) =>
    response.url().endsWith("/api/categorization/rules/update") && response.request().method() === "POST")
  await shell.page.getByRole("button", { name: "Apply change", exact: true }).click()
  expect((await conflict).status()).toBe(409)
  await expect(shell.page.getByRole("button", { name: "Reload rules", exact: true })).toBeEnabled()
  expect((await rules(shell))[0]).toMatchObject({ category: "Home", revision: rule.revision + 1 })
  await shell.page.getByRole("button", { name: "Reload rules", exact: true }).click()
  await expect(shell.page.getByRole("button", { name: "Apply change", exact: true })).toHaveCount(0)
  await other.close()
})

test("double apply and route unmount retain one in-flight persisted correction lock", async ({ shell }) => {
  const { saved: [rule] } = await seed(shell)
  await openRule(shell, rule)
  await editCategory(shell.page)
  await preview(shell.page)
  await shell.page.getByRole("searchbox", { name: "Search rules", exact: true }).fill("hidden selected rule")
  let writes = 0
  const reached = gate()
  const held = gate()
  const delivered = gate()
  await shell.page.route("**/api/categorization/rules/update", async (route) => {
    writes += 1
    reached.release()
    await held.promise
    const response = await route.fetch()
    await route.fulfill({ response })
    delivered.release()
  })
  // Two activations in the same event turn also exercise the synchronous lock.
  await shell.page.getByRole("button", { name: "Apply change", exact: true }).evaluate((button: HTMLButtonElement) => {
    button.click()
    button.click()
  })
  await reached.promise
  await expect(shell.page.getByRole("searchbox", { name: "Search rules", exact: true })).toBeDisabled()
  await shell.page.getByRole("link", { name: "Transactions", exact: true }).click()
  await shell.page.getByRole("link", { name: "Rules", exact: true }).click()
  await expect(shell.page.getByRole("button", { name: "Change category", exact: true })).toBeDisabled()
  expect(writes).toBe(1)
  held.release()
  await delivered.promise
  await expect.poll(async () => (await rules(shell))[0].revision).toBe(rule.revision + 1)
  await expect(shell.page.getByRole("button", { name: "Change category", exact: true })).toBeEnabled()
  await expect(shell.page.getByRole("searchbox", { name: "Search rules", exact: true })).toBeFocused()
  expect((await rules(shell))[0].category).toBe("Health")
  expect(writes).toBe(1)
})

test("lost reply stays locked through failed reconciliation then verifies saved desired revision without replay", async ({ shell }) => {
  const { saved: [rule] } = await seed(shell)
  await openRule(shell, rule)
  await editCategory(shell.page)
  await preview(shell.page)
  let writes = 0
  await shell.page.route("**/api/categorization/rules/update", async (route) => {
    writes += 1
    await route.fetch()
    await route.abort("failed")
  })
  let failRead = true
  let returnMismatchedState = false
  let failedReads = 0
  await shell.page.route("**/api/categorization/rules?**", async (route) => {
    if (failRead) {
      failedReads += 1
      await route.fulfill({ status: 503, json: { error: "Fictional reconciliation unavailable" } })
    } else if (returnMismatchedState) {
      const response = await route.fetch()
      const state = await response.json() as { rules: CategorizationRule[] }
      // A revision increment alone is not proof that our desired edit saved.
      state.rules = state.rules.map((saved) => saved.id === rule.id ? { ...saved, category: "Home" } : saved)
      await route.fulfill({ response, json: state })
    } else await route.continue()
  })
  await shell.page.getByRole("button", { name: "Apply change", exact: true }).click()
  const reload = shell.page.getByRole("button", { name: "Reload saved state", exact: true })
  await expect(reload).toBeVisible()
  await reload.click()
  await expect.poll(() => failedReads).toBeGreaterThan(0)
  await expect(reload).toBeEnabled()
  await expect(shell.page.getByRole("button", { name: "Change category", exact: true })).toBeDisabled()
  expect(writes).toBe(1)
  expect((await rules(shell))[0]).toMatchObject({ revision: rule.revision + 1, category: "Health" })
  failRead = false
  returnMismatchedState = true
  await reload.click()
  await expect(reload).toBeEnabled()
  await expect(shell.page.getByRole("button", { name: "Change category", exact: true })).toBeDisabled()
  expect(writes).toBe(1)
  returnMismatchedState = false
  await reload.click()
  await expect(reload).toHaveCount(0)
  await expect(shell.page.getByRole("button", { name: "Change category", exact: true })).toBeEnabled()
  expect((await rules(shell))[0]).toMatchObject({ revision: rule.revision + 1, category: "Health" })
  expect(writes).toBe(1)
})
