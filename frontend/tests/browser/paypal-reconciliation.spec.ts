import { writeFile } from "node:fs/promises"
import { expect, test } from "./fixtures"
import { operationId, postJson, type PlanningWorkspace } from "./planning-helpers"
import { paypalCsv } from "./paypal-fixtures"
import { lifecycleContrast } from "./lifecycle-contrast"

async function seed(shell: PlanningWorkspace, manual = false, ambiguous = false) {
  const description = "PAYPAL * Fictional Cedar Books"
  await postJson(shell, "/api/merchant-rules", { scope: "exact_description", value: description,
    category: "Shopping", account: "Fictional bank" })
  const preview = await postJson<{ token: string }>(shell, "/api/preview", {
    source: `Date,Description,Amount\n2026-11-25,${description},-17.43\n${ambiguous ? "2026-11-25,PAYPAL * Fictional competing books,-17.43\n" : ""}`,
    account: "Fictional bank", mapping: {},
  })
  await postJson(shell, "/api/commit", { token: preview.token, selected: ambiguous ? [0, 1] : [0] })
  const rows = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()
  const bank = rows.find((row: { description: string }) => row.description === description)
  if (manual) await postJson(shell, "/api/update", { id: bank.id, expected: {
    kind: "expense", category: "Shopping", irregular: false, group_name: "",
  }, changes: { kind: "expense", category: "Shopping", irregular: false, group_name: "" },
    expected_review_version: bank.review_version })
  const account = await postJson<{ account: { id: number } }>(shell, "/api/accounts", {
    name: "Fictional PayPal", account_type: "paypal", operation_id: operationId(),
  })
  const source = paypalCsv([
    { Date: "11/24/2026", Time: "10:11:12", TimeZone: "PST", Name: "Fictional Cedar Books",
      Type: "Express Checkout Payment", Status: "Completed", Currency: "CAD", Amount: "-17.43",
      Fees: "0", Total: "-17.43", "Transaction ID": "fictional-cedar-sale" },
    { Date: "11/24/2026", Time: "10:11:12", TimeZone: "PST",
      Type: "Bank Deposit to PP Account", Status: "Pending", Currency: "CAD", Amount: "17.43",
      Fees: "0", Total: "17.43", "Transaction ID": "fictional-cedar-funding" },
  ])
  const paypal = await postJson<{ token: string }>(shell, "/api/preview", {
    source, account_id: account.account.id, mapping: { adapter: "paypal", date_format: "%m/%d/%Y" },
  })
  await postJson(shell, "/api/commit", { token: paypal.token, selected: [0] })
  return bank.id as number
}

test("temporary reconciliation previews retained sources, cancels without writes, then counts Shopping once", async ({ shell }) => {
  const bank = await seed(shell)
  const before = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()
  await shell.page.goto(`${shell.productionUrl}/#paypal-reconciliation`)
  await shell.page.getByRole("button", { name: `Inspect bank transaction ${bank}`, exact: true }).click()
  await shell.page.getByRole("button", { name: "Preview bank and merchant correction", exact: true }).click()
  await expect(shell.page.getByLabel("Projected spending effects")).toContainText("$34.86 before; $17.43 after")
  await expect(shell.page.getByRole("button", { name: "Confirm reconciliation", exact: true })).toBeDisabled()
  const merchant = shell.page.getByRole("region", { name: "PayPal merchant purchase before correction", exact: true })
  await merchant.getByText("Original source row", { exact: true }).click()
  await expect(merchant.getByText("Unchanged original cells", { exact: false })).toBeVisible()
  await shell.page.getByRole("link", { name: "Inspect retained funding and lifecycle rows", exact: true }).click()
  await expect(shell.page.getByText(/Bank Deposit to PP Account/).first()).toBeVisible()
  await shell.page.getByRole("link", { name: "PayPal reconciliation", exact: true }).click()
  await expect(shell.page.getByLabel("Projected spending effects")).toBeVisible()
  await shell.page.getByRole("button", { name: "Cancel correction", exact: true }).click()
  await expect(shell.page.getByRole("button", { name: "Preview bank and merchant correction", exact: true })).toBeFocused()
  expect(await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()).toEqual(before)
  await shell.page.getByRole("checkbox", { name: /Also remember exact bank/ }).check()
  await shell.page.getByRole("button", { name: "Preview bank and merchant correction", exact: true }).click()
  await expect(shell.page.getByLabel("Future reuse scopes")).toContainText("outflows only")
  await shell.page.getByRole("checkbox", { name: /I confirm this bank funding/ }).check()
  await shell.page.getByRole("button", { name: "Confirm reconciliation", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal reconciliation status", { exact: true })).toContainText("Reconciliation saved")
  const after = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()
  expect(after).toHaveLength(2)
  expect(after.find((row: { id: number }) => row.id === bank).paypal_transfer_status).toBe("matched")
  expect(after.every((row: { category: string }) => row.category === "Shopping")).toBe(true)
  const report = await (await shell.api.get(`${shell.productionUrl}/api/dashboard?month=2026-11&all=1&basis=actual`)).json()
  expect(report.total_cents).toBe(1743)
  await shell.page.getByRole("button", { name: "Reload reconciliation inventory", exact: true }).click()
  await expect(shell.page.getByText(/No bank PayPal expense candidates remain/)).toBeVisible()
})

test("protected bank requires specific consent and changing reuse invalidates the preview", async ({ shell }) => {
  const bank = await seed(shell, true)
  await shell.page.goto(`${shell.productionUrl}/#paypal-reconciliation`)
  await shell.page.getByRole("button", { name: `Inspect bank transaction ${bank}`, exact: true }).click()
  const preview = shell.page.getByRole("button", { name: "Preview bank and merchant correction", exact: true })
  await expect(preview).toBeDisabled()
  await shell.page.getByRole("checkbox", { name: /Explicitly replace this bank/ }).check()
  await preview.click()
  await expect(shell.page.getByLabel("Projected spending effects")).toBeVisible()
  await shell.page.getByRole("checkbox", { name: /Also remember exact bank/ }).check()
  await expect(shell.page.getByRole("button", { name: "Confirm reconciliation", exact: true })).toHaveCount(0)
  await preview.click()
  await shell.page.getByRole("checkbox", { name: /I confirm this bank funding/ }).check()
  await shell.page.getByRole("button", { name: "Confirm reconciliation", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal reconciliation status", { exact: true })).toContainText("saved")
})

test("ambiguous full-pool funding cannot be forced by selecting a bank expense", async ({ shell }) => {
  const bank = await seed(shell, false, true)
  await shell.page.goto(`${shell.productionUrl}/#paypal-reconciliation`)
  await expect(shell.page.getByText(/Ambiguous or competing funding/)).toHaveCount(2)
  await shell.page.getByRole("button", { name: `Inspect bank transaction ${bank}`, exact: true }).click()
  await expect(shell.page.getByRole("button", { name: "Preview bank and merchant correction", exact: true })).toBeDisabled()
})

test("lost reconciliation reply remains globally locked across navigation until exact receipt recovery", async ({ shell }) => {
  const bank = await seed(shell)
  await shell.page.goto(`${shell.productionUrl}/#paypal-reconciliation`)
  await shell.page.getByRole("button", { name: `Inspect bank transaction ${bank}`, exact: true }).click()
  await shell.page.getByRole("button", { name: "Preview bank and merchant correction", exact: true }).click()
  await shell.page.getByRole("checkbox", { name: /I confirm this bank funding/ }).check()
  let writes = 0
  await shell.page.route("**/api/paypal/reconciliation", async route => {
    if (route.request().method() !== "POST") return route.continue()
    writes++
    expect((await route.fetch()).ok()).toBe(true)
    await route.abort("failed")
  })
  await shell.page.getByRole("button", { name: "Confirm reconciliation", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal reconciliation status", { exact: true })).toContainText("outcome unknown")
  await shell.page.getByRole("link", { name: "Overview", exact: true }).first().click()
  await shell.page.getByRole("link", { name: "Return to PayPal reconciliation", exact: true }).click()
  await expect(shell.page.getByRole("heading", { name: "PayPal reconciliation", exact: true })).toBeVisible()
  await shell.page.getByRole("link", { name: "Overview", exact: true }).first().click()
  await shell.page.getByRole("button", { name: "Check exact reconciliation operation", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal reconciliation status", { exact: true })).toContainText("Reconciliation saved")
  expect(writes).toBe(1)
})

test("stale correction conflicts and failed inventory refresh keeps old rows explicitly stale", async ({ shell }) => {
  const bank = await seed(shell)
  await shell.page.goto(`${shell.productionUrl}/#paypal-reconciliation`)
  await shell.page.getByRole("button", { name: `Inspect bank transaction ${bank}`, exact: true }).click()
  await shell.page.getByRole("button", { name: "Preview bank and merchant correction", exact: true }).click()
  await shell.page.getByRole("checkbox", { name: /I confirm this bank funding/ }).check()
  await shell.seedReviewTransactions(["Fictional unrelated concurrent import"])
  await shell.page.getByRole("button", { name: "Confirm reconciliation", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal reconciliation status", { exact: true })).toContainText("not accepted")
  await shell.page.route("**/api/paypal/reconciliation?*", route => route.fulfill({
    status: 503, contentType: "application/json", body: JSON.stringify({ error: "fictional unavailable" }),
  }))
  await shell.page.getByRole("button", { name: "Reload reconciliation inventory", exact: true }).click()
  await expect(shell.page.getByText("Retained inventory is stale.", { exact: false })).toBeVisible()
  await expect(shell.page.getByRole("button", { name: `Inspect bank transaction ${bank}`, exact: true })).toBeDisabled()
})

test("verified absent correction unlocks only a new preview; failed status reads remain locked", async ({ shell }) => {
  const bank = await seed(shell)
  await shell.page.goto(`${shell.productionUrl}/#paypal-reconciliation`)
  await shell.page.getByRole("button", { name: `Inspect bank transaction ${bank}`, exact: true }).click()
  await shell.page.getByRole("button", { name: "Preview bank and merchant correction", exact: true }).click()
  await shell.page.getByRole("checkbox", { name: /I confirm this bank funding/ }).check()
  let writes = 0
  await shell.page.route("**/api/paypal/reconciliation", async route => { writes++; await route.abort("failed") })
  await shell.page.getByRole("button", { name: "Confirm reconciliation", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal reconciliation status", { exact: true })).toContainText("outcome unknown")
  await shell.page.route("**/api/paypal/reconciliation/operations?*", route => route.fulfill({
    status: 503, contentType: "application/json", body: JSON.stringify({ error: "fictional status unavailable" }),
  }))
  await shell.page.getByRole("button", { name: "Check exact reconciliation operation", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal reconciliation status", { exact: true })).toContainText("remain locked")
  await expect(shell.page.getByRole("button", { name: "Reload reconciliation inventory", exact: true })).toBeDisabled()
  await shell.page.unroute("**/api/paypal/reconciliation/operations?*")
  await shell.page.getByRole("button", { name: "Check exact reconciliation operation", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal reconciliation status", { exact: true })).toContainText("was not saved")
  await expect(shell.page.getByRole("button", { name: "Confirm reconciliation", exact: true })).toHaveCount(0)
  expect(writes).toBe(1)
})

test("restore invalidates a pre-restore pair preview instead of changing restored decisions", async ({ shell }) => {
  const bank = await seed(shell)
  await shell.page.goto(`${shell.productionUrl}/#paypal-reconciliation`)
  await shell.page.getByRole("button", { name: `Inspect bank transaction ${bank}`, exact: true }).click()
  await shell.page.getByRole("button", { name: "Preview bank and merchant correction", exact: true }).click()
  await shell.page.getByRole("checkbox", { name: /I confirm this bank funding/ }).check()
  const backup = await postJson<{ download_token: string }>(shell, "/api/backups", {})
  const bytes = await (await shell.api.get(`${shell.productionUrl}/api/backups/download?token=${backup.download_token}`)).body()
  const staged = await postJson<{ preview_token: string }>(shell, "/api/restore/preview", { package_base64: bytes.toString("base64") })
  await postJson(shell, "/api/restore", { preview_token: staged.preview_token, operation_id: operationId(), confirm: true })
  await shell.page.getByRole("button", { name: "Confirm reconciliation", exact: true }).click()
  await expect(shell.page.getByLabel("PayPal reconciliation status", { exact: true })).toContainText("not accepted")
  const rows = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()
  expect(rows.find((row: { id: number }) => row.id === bank).transaction_type).toBe("expense")
})

test("all inventory pages, blocked evidence and separate correction links remain reachable", async ({ shell }) => {
  await seed(shell)
  const source = "Date,Description,Amount\n" + Array.from({ length: 22 }, (_, index) =>
    `2026-11-26,PAYPAL * Fictional unmatched ${index},-${20 + index}.01\n`).join("")
  const preview = await postJson<{ token: string }>(shell, "/api/preview", { source, account: "Fictional bank", mapping: {} })
  await postJson(shell, "/api/commit", { token: preview.token, selected: Array.from({ length: 22 }, (_, index) => index) })
  await shell.page.goto(`${shell.productionUrl}/#paypal-reconciliation`)
  await expect(shell.page.getByRole("heading", { name: "Unreconciled bank charges (23)" })).toBeVisible()
  await shell.page.getByRole("button", { name: "Next charges", exact: true }).click()
  await expect(shell.page.getByText("Showing 21–23 of 23", { exact: true })).toBeVisible()
  await shell.page.getByRole("button", { name: "Previous charges", exact: true }).click()
  await expect(shell.page.getByText("Showing 1–20 of 23", { exact: true })).toBeVisible()
  await shell.page.getByRole("button", { name: /Inspect bank transaction/ }).first().click()
  const evidence = shell.page.getByRole("region", { name: "Bank expense before correction", exact: true })
  await evidence.getByText("Original source row", { exact: true }).click()
  await expect(evidence.getByText(/Unchanged original cells/)).toBeVisible()
  await expect(shell.page.getByRole("button", { name: "Preview bank and merchant correction", exact: true })).toBeDisabled()
  await shell.page.getByRole("link", { name: "Review transaction decisions separately", exact: true }).click()
  await expect(shell.page.getByRole("heading", { name: "Transactions", exact: true })).toBeVisible()
  await shell.page.getByRole("link", { name: "PayPal reconciliation", exact: true }).click()
  await expect(shell.page.getByRole("region", { name: "Bank expense before correction", exact: true })).toBeVisible()
})

for (const layout of [{ width: 1440, zoom: 1 }, { width: 320, zoom: 1 }, { width: 768, zoom: 2 }]) {
  for (const input of ["pointer", "keyboard"] as const) {
    test(`populated inventory brings inspection into view and moves focus: ${layout.width} zoom ${layout.zoom} ${input}`, async ({ shell }) => {
      await seed(shell)
      const source = "Date,Description,Amount\n" + Array.from({ length: 22 }, (_, index) =>
        `2026-11-26,PAYPAL * Fictional inspection ${index},-${30 + index}.01\n`).join("")
      const preview = await postJson<{ token: string }>(shell, "/api/preview", { source, account: "Fictional bank", mapping: {} })
      await postJson(shell, "/api/commit", { token: preview.token, selected: Array.from({ length: 22 }, (_, index) => index) })
      const before = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()
      await shell.page.setViewportSize({ width: layout.width, height: 900 })
      await shell.page.emulateMedia({ colorScheme: input === "keyboard" ? "dark" : "light", reducedMotion: "reduce" })
      await shell.page.goto(`${shell.productionUrl}/#paypal-reconciliation`)
      await shell.page.evaluate(zoom => { document.documentElement.style.zoom = String(zoom) }, layout.zoom)
      const button = shell.page.getByRole("button", { name: /Inspect bank transaction/ }).first()
      const heading = shell.page.getByRole("heading", { name: "Review this correction", exact: true })
      for (let attempt = 0; attempt < 2; attempt++) {
        if (input === "pointer") await button.click()
        else { await button.focus(); await shell.page.keyboard.press("Enter") }
        await shell.page.evaluate(() => new Promise<void>(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        await expect(heading).toBeInViewport()
        await expect(heading).toBeFocused()
        if (input === "keyboard") {
          await expect(heading).toHaveCSS("outline-style", "solid")
          await expect(heading).toHaveCSS("outline-width", "2px")
          expect(await heading.evaluate(element => {
            const style = getComputedStyle(element)
            return style.outlineColor === style.color
          })).toBe(true)
        }
      }
      expect(await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()).toEqual(before)
    })
  }
}

for (const colorScheme of ["light", "dark"] as const) {
  for (const layout of [{ width: 320, zoom: 1 }, { width: 768, zoom: 1 }, { width: 1440, zoom: 1 }, { width: 768, zoom: 2 }]) {
    test(`reconciliation craft ${colorScheme} ${layout.width} zoom ${layout.zoom}`, async ({ shell }, info) => {
      const errors: string[] = []
      shell.page.on("pageerror", error => errors.push(error.message))
      shell.page.on("console", message => { if (message.type() === "error") errors.push(message.text()) })
      const bank = await seed(shell)
      await shell.page.setViewportSize({ width: layout.width, height: 1000 })
      await shell.page.emulateMedia({ colorScheme, reducedMotion: "reduce" })
      await shell.page.goto(`${shell.productionUrl}/#paypal-reconciliation`)
      await shell.page.evaluate(zoom => { document.documentElement.style.zoom = String(zoom) }, layout.zoom)
      await shell.page.getByRole("button", { name: `Inspect bank transaction ${bank}`, exact: true }).click()
      const preview = shell.page.getByRole("button", { name: "Preview bank and merchant correction", exact: true })
      await preview.focus(); await shell.page.keyboard.press("Enter")
      const confirm = shell.page.getByRole("checkbox", { name: /I confirm this bank funding/ })
      await confirm.focus(); await shell.page.keyboard.press("Space")
      await shell.page.keyboard.press("Tab")
      await expect(shell.page.getByRole("button", { name: "Confirm reconciliation", exact: true })).toBeFocused()
      const controls = shell.page.getByLabel("Temporary PayPal reconciliation", { exact: true })
      const path = info.outputPath("reconciliation-contrast.json")
      await writeFile(path, JSON.stringify(await lifecycleContrast(controls), null, 2))
      for (const bounds of await controls.locator("button,label").evaluateAll(elements => elements
        .filter(element => element.getClientRects().length).map(element => {
          const rect = element.getBoundingClientRect(), scale = Number(getComputedStyle(document.documentElement).zoom) || 1
          return { width: rect.width / scale, height: rect.height / scale }
        }))) {
        expect(bounds.width).toBeGreaterThanOrEqual(44); expect(bounds.height).toBeGreaterThanOrEqual(44)
      }
      expect(await shell.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
      await shell.page.evaluate(() => window.scrollTo(0, 0))
      await shell.page.screenshot({ path: info.outputPath(`reconciliation-${colorScheme}-${layout.width}-zoom-${layout.zoom}.png`), fullPage: true })
      await shell.page.keyboard.press("Tab"); await shell.page.keyboard.press("Enter")
      await expect(preview).toBeFocused()
      expect(errors).toEqual([])
    })
  }
}
