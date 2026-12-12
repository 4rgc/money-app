import { expect, test } from "./fixtures"
import { writeFile } from "node:fs/promises"
import { operationId, postJson } from "./planning-helpers"
import { lifecycleContrast } from "./lifecycle-contrast"

const inboxLink = (page: import("@playwright/test").Page) => page.getByRole("link", { name: /^Inbox/ }).first()

test("explicit retained-evidence re-evaluation resolves an old group and clears only its underlying inbox question", async ({ shell }) => {
  const group = await shell.seedLegacyPayPal()
  const before = await (await shell.api.get(`${shell.productionUrl}/api/paypal/groups?id=${group}`)).json()
  await shell.page.goto(`${shell.productionUrl}/#review?paypal-group=${group}`)
  await expect(inboxLink(shell.page)).toHaveAccessibleName("Inbox (1 open)")
  await expect(shell.page.getByText("Earlier interpretation needs review", { exact: true })).toBeVisible()
  const controls = shell.page.getByRole("region", { name: "Re-evaluate retained PayPal evidence", exact: true })
  await controls.getByRole("button", { name: "Preview retained-evidence re-evaluation", exact: true }).click()
  await expect(controls.getByText(/1 newly resolved, 0 still unresolved; 1 new merchant/)).toBeVisible()
  expect(await (await shell.api.get(`${shell.productionUrl}/api/paypal/groups?id=${group}`)).json()).toEqual(before)
  await expect(controls.getByRole("button", { name: "Re-evaluate this retained group", exact: true })).toBeDisabled()
  await controls.getByRole("button", { name: "Cancel re-evaluation", exact: true }).click()
  await expect(controls.getByRole("button", { name: "Preview retained-evidence re-evaluation", exact: true })).toBeFocused()
  await controls.getByRole("button", { name: "Preview retained-evidence re-evaluation", exact: true }).click()
  await controls.getByRole("checkbox").check()
  await controls.getByRole("button", { name: "Re-evaluate this retained group", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal re-evaluation status", { exact: true })).toContainText("1 resolved; 0 still unresolved")
  await expect(shell.page.getByText(/Linked transaction records: 1/)).toBeVisible()
  expect((await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json())).toHaveLength(1)
  expect((await (await shell.api.get(`${shell.productionUrl}/api/paypal/groups?id=${group}`)).json()).rows).toEqual(before.rows)
  await shell.page.goto(`${shell.productionUrl}/#inbox`)
  await expect(shell.page.getByRole("article", { name: "We couldn't read this PayPal activity" })).toHaveCount(0)
  await expect(shell.page.getByRole("article").getByRole("heading", { level: 2 })).toHaveText(/^What category is /)
})

test("missing CAD remains a single honest problem after repeated explicit re-evaluation", async ({ shell }) => {
  const group = await shell.seedLegacyPayPal(true)
  await shell.page.goto(`${shell.productionUrl}/#review?paypal-group=${group}`)
  const controls = shell.page.getByRole("region", { name: "Re-evaluate retained PayPal evidence", exact: true })
  for (let attempt = 0; attempt < 2; attempt++) {
    await controls.getByRole("button", { name: "Preview retained-evidence re-evaluation", exact: true }).click()
    await controls.getByRole("checkbox").check()
    await controls.getByRole("button", { name: "Re-evaluate this retained group", exact: true }).click()
    await expect(shell.page.getByLabel("PayPal re-evaluation status", { exact: true })).toContainText("0 resolved; 1 still unresolved")
    await expect(shell.page.getByText("Missing authoritative CAD evidence", { exact: true })).toBeVisible()
    await expect(controls.getByRole("checkbox")).toHaveCount(0)
  }
  const problems = await (await shell.api.get(`${shell.productionUrl}/api/paypal/problems`)).json()
  expect(problems.problems).toHaveLength(1)
  expect(problems.problems[0].problem_kind).toBe("missing_cad_evidence")
  expect((await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json())).toEqual([])
  await shell.page.goto(`${shell.productionUrl}/#inbox`)
  await expect(shell.page.getByRole("status").filter({ hasText: "Nothing needs your answer." })).toBeVisible()
})

test("lost re-evaluation reply stays globally locked through navigation until exact receipt recovery", async ({ shell }, info) => {
  const group = await shell.seedLegacyPayPal()
  await shell.page.goto(`${shell.productionUrl}/#review?paypal-group=${group}`)
  const controls = shell.page.getByRole("region", { name: "Re-evaluate retained PayPal evidence", exact: true })
  await controls.getByRole("button", { name: "Preview retained-evidence re-evaluation", exact: true }).click()
  await controls.getByRole("checkbox").check()
  let writes = 0
  await shell.page.route("**/api/paypal/reprocess", async route => {
    writes++
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    await route.abort("failed")
  })
  await controls.getByRole("button", { name: "Re-evaluate this retained group", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal re-evaluation status", { exact: true })).toContainText("outcome unknown")
  for (const colorScheme of ["light", "dark"] as const) {
    await shell.page.emulateMedia({ colorScheme })
    const path = info.outputPath(`re-evaluation-recovery-${colorScheme}-contrast.json`)
    await writeFile(path, JSON.stringify(await lifecycleContrast(shell.page.getByLabel("PayPal re-evaluation status", { exact: true })), null, 2))
    await info.attach(`Re-evaluation recovery ${colorScheme}`, { path, contentType: "application/json" })
  }
  await shell.page.getByRole("link", { name: "Overview", exact: true }).first().click()
  await expect(shell.page.getByRole("button", { name: "Check exact re-evaluation operation", exact: true })).toBeVisible()
  await shell.page.getByRole("button", { name: "Check exact re-evaluation operation", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal re-evaluation status", { exact: true })).toContainText("1 resolved; 0 still unresolved")
  expect(writes).toBe(1)
})

test("changed financial baseline rejects re-evaluation and preserves the retained problem", async ({ shell }) => {
  const group = await shell.seedLegacyPayPal()
  await shell.page.goto(`${shell.productionUrl}/#review?paypal-group=${group}`)
  const controls = shell.page.getByRole("region", { name: "Re-evaluate retained PayPal evidence", exact: true })
  await controls.getByRole("button", { name: "Preview retained-evidence re-evaluation", exact: true }).click()
  await controls.getByRole("checkbox").check()
  await shell.seedReviewTransactions(["Fictional competing import"])
  await controls.getByRole("button", { name: "Re-evaluate this retained group", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal re-evaluation status", { exact: true })).toContainText("baseline changed")
  const groupAfter = await (await shell.api.get(`${shell.productionUrl}/api/paypal/groups?id=${group}`)).json()
  expect(groupAfter.status).toBe("unresolved")
  expect(groupAfter.transaction_ids).toHaveLength(0)
})

test("a failed background inbox count keeps the last count until the next visit reads it", async ({ shell }) => {
  const group = await shell.seedLegacyPayPal()
  await shell.page.goto(`${shell.productionUrl}/#review?paypal-group=${group}`)
  await expect(inboxLink(shell.page)).toHaveAccessibleName("Inbox (1 open)")
  await shell.page.route("**/api/inbox", route => route.fulfill({
    status: 503, contentType: "application/json", body: JSON.stringify({ error: "fictional refresh failure" }),
  }))
  const controls = shell.page.getByRole("region", { name: "Re-evaluate retained PayPal evidence", exact: true })
  await controls.getByRole("button", { name: "Preview retained-evidence re-evaluation", exact: true }).click()
  await controls.getByRole("checkbox").check()
  await controls.getByRole("button", { name: "Re-evaluate this retained group", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal re-evaluation status", { exact: true })).toContainText("1 resolved")
  await expect(inboxLink(shell.page)).toHaveAccessibleName("Inbox (1 open)")
  await expect(shell.page.getByRole("alert").filter({ hasText: "Inbox unavailable" })).toHaveCount(0)
  await shell.page.goto(`${shell.productionUrl}/#inbox`)
  await expect(shell.page.getByRole("alert").filter({ hasText: "Inbox unavailable" })).toBeVisible()
  await shell.page.unroute("**/api/inbox")
  await shell.page.getByRole("button", { name: "Retry", exact: true }).click()
  await expect(shell.page.getByRole("status").filter({ hasText: "1 question open." })).toBeVisible()
  await expect(shell.page.getByRole("article", { name: "We couldn't read this PayPal activity" })).toHaveCount(0)
  await expect(shell.page.getByRole("article").getByRole("heading", { level: 2 })).toHaveText(/^What category is /)
})

test("an old tab cannot publish a pre-restore re-evaluation preview into the replaced workspace", async ({ shell }) => {
  const group = await shell.seedLegacyPayPal()
  await shell.page.goto(`${shell.productionUrl}/#review?paypal-group=${group}`)
  const controls = shell.page.getByRole("region", { name: "Re-evaluate retained PayPal evidence", exact: true })
  await controls.getByRole("button", { name: "Preview retained-evidence re-evaluation", exact: true }).click()
  await controls.getByRole("checkbox").check()
  const backup = await postJson<{ download_token: string }>(shell, "/api/backups", {})
  const bytes = await (await shell.api.get(`${shell.productionUrl}/api/backups/download?token=${backup.download_token}`)).body()
  const restorePreview = await postJson<{ preview_token: string }>(shell, "/api/restore/preview", { package_base64: bytes.toString("base64") })
  await postJson(shell, "/api/restore", { preview_token: restorePreview.preview_token, operation_id: operationId(), confirm: true })
  await controls.getByRole("button", { name: "Re-evaluate this retained group", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal re-evaluation status", { exact: true })).toContainText("not accepted")
  expect((await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json())).toEqual([])
  expect((await (await shell.api.get(`${shell.productionUrl}/api/paypal/groups?id=${group}`)).json()).status).toBe("unresolved")
})

for (const colorScheme of ["light", "dark"] as const) {
  for (const layout of [{ width: 320, zoom: 1 }, { width: 768, zoom: 1 }, { width: 1440, zoom: 1 }, { width: 768, zoom: 2 }]) {
    test(`retained re-evaluation keyboard and reflow ${colorScheme} ${layout.width} zoom ${layout.zoom}`, async ({ shell }, info) => {
      const group = await shell.seedLegacyPayPal()
      await shell.page.setViewportSize({ width: layout.width, height: 1000 })
      await shell.page.emulateMedia({ colorScheme, reducedMotion: "reduce" })
      await shell.page.goto(`${shell.productionUrl}/#review?paypal-group=${group}`)
      await shell.page.evaluate(zoom => { document.documentElement.style.zoom = String(zoom) }, layout.zoom)
      const controls = shell.page.getByRole("region", { name: "Re-evaluate retained PayPal evidence", exact: true })
      const preview = controls.getByRole("button", { name: "Preview retained-evidence re-evaluation", exact: true })
      await preview.focus(); await shell.page.keyboard.press("Enter")
      await controls.getByRole("checkbox").focus(); await shell.page.keyboard.press("Space")
      await shell.page.keyboard.press("Tab")
      await expect(controls.getByRole("button", { name: "Re-evaluate this retained group", exact: true })).toBeFocused()
      await shell.page.keyboard.press("Tab"); await shell.page.keyboard.press("Enter")
      await expect(preview).toBeFocused()
      expect(await shell.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
      await preview.click()
      await controls.getByRole("checkbox").check()
      const contrastPath = info.outputPath("re-evaluation-contrast.json")
      await writeFile(contrastPath, JSON.stringify(await lifecycleContrast(controls), null, 2))
      await info.attach("Measured re-evaluation contrast", { path: contrastPath, contentType: "application/json" })
      for (const bounds of await controls.locator("button,label").evaluateAll(elements => elements
        .filter(element => element.getClientRects().length)
        .map(element => {
          const rect = element.getBoundingClientRect(), scale = Number(getComputedStyle(document.documentElement).zoom) || 1
          return { name: element.textContent, height: rect.height / scale, width: rect.width / scale }
        }))) {
        expect(bounds.height, `${bounds.name}: target height`).toBeGreaterThanOrEqual(43.5)
        expect(bounds.width, `${bounds.name}: target width`).toBeGreaterThanOrEqual(43.5)
      }
      const path = info.outputPath(`re-evaluation-${colorScheme}-${layout.width}-zoom-${layout.zoom}.png`)
      await shell.page.screenshot({ path, fullPage: true, animations: "disabled" })
      await info.attach("Fictional retained re-evaluation", { path, contentType: "image/png" })
    })
  }
}
