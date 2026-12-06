import { expect, test } from "./fixtures"
import type { Page } from "@playwright/test"
import { savedTransactions, updateReview } from "./planning-helpers"
import { addUsdCard, importUsdCharges, key, candidatesFor, chooseCharge, expectNoPageOverflow, expectTapTarget, tabTo, get, importCharges, importPayPal, onlyPurchase,
  openMatching, previewAndConfirm, purchaseRows, reviewPurchase, seedWorld } from "./matching-helpers"

test("zero qualifying charges: ranked list, out-of-limit choice, preview, confirm and exact receipt", async ({ shell }, info) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  await importPayPal(shell, world, purchaseRows())
  await importCharges(shell, world, [
    { date: "2017-01-06", description: "Amex Harbor Cafe later", amount: "-13.80" },
    { date: "2017-01-04", description: "Amex Harbor Cafe order", amount: "-15.00" },
  ])
  const purchase = await onlyPurchase(shell)
  expect(purchase.conditions).toContain("matching_needed")
  const before = await candidatesFor(shell, purchase)
  expect(before.outcome).toMatchObject({ status: "review", reasons: ["no_qualifying_charge"] })

  const writes: string[] = []
  page.on("request", request => { if (request.method() === "POST") writes.push(new URL(request.url()).pathname) })
  await openMatching(page, url)
  const region = await reviewPurchase(page, "Fictional Harbor Cafe")
  await expect(page.getByText("This purchase needs you to choose a charge.")).toBeVisible()
  await expect(page.getByText(/No charge is close enough to count automatically/)).toBeVisible()
  const cards = region.getByRole("listitem")
  await expect(cards).toHaveCount(2)
  await expect(cards.nth(0)).toContainText("Fictional Amex charge of CAD 15.00 on Jan 4, 2017")
  await expect(cards.nth(0)).toContainText("Closest in time, then in amount")
  await expect(cards.nth(0)).toContainText("Posted on the same day")
  await expect(cards.nth(0)).toContainText("CAD 1.40 more than the expected CAD 13.60")
  await expect(cards.nth(0)).toContainText("Outside automatic matching: 50 cents or more from the expected amount")
  await expect(cards.nth(1)).toContainText("Fictional Amex charge of CAD 13.80 on Jan 6, 2017")
  await expect(cards.nth(1)).toContainText("Posted 2 calendar days apart")
  await expect(cards.nth(1)).toContainText("20¢ more than the expected CAD 13.60")
  await expect(cards.nth(1)).toContainText("more than 1 calendar day from the purchase")
  await page.getByText("How PayPal records this purchase").click()
  await expect(page.getByText("PayPal purchase incoming bank funds are PayPal's record of the money it received")).toBeVisible()
  await expect(page.getByRole("link", { name: "Inspect conversion records and original PayPal rows" })).toHaveAttribute("href", /#review\?paypal-group=[a-f0-9]{64}/)
  expect(writes).toEqual([])

  await chooseCharge(page, /^Choose Fictional Amex CAD 15.00 on Jan 4, 2017/)
  await expect(page.getByRole("heading", { name: /^Your choice: Fictional Amex CAD 15.00/ })).toBeVisible()
  await expect(page.getByRole("button", { name: "Confirm match", exact: true })).toHaveCount(0)
  expect(writes).toEqual([])
  await previewAndConfirm(page)
  const effects = page.getByRole("region", { name: "What changes if you confirm" })
  await expect(effects).toContainText("becomes the PayPal purchase outgoing bank charge")
  await expect(effects).toContainText("counts CAD 15.00 as actual spending, once, on Jan 4, 2017")
  await expect(effects).toContainText("Clears: Needs an account charge chosen, CAD value unavailable")
  expect((await candidatesFor(shell, purchase)).snapshot_id).toBe(before.snapshot_id)
  expect(writes).toEqual(["/api/paypal/currency-match/preview"])
  await page.screenshot({ path: info.outputPath("fictional-matching-preview-1440.png"), fullPage: true })
  await page.getByRole("button", { name: "Confirm match", exact: true }).click()
  await expect(page.getByRole("status").filter({ hasText: "Match saved" })).toBeFocused()
  await expect(page.getByText(/The purchase now counts CAD 15.00 as actual spending, once/)).toBeVisible()
  const after = await get<{ items: { matching_state: string; cad_amount_cents: number | null; conditions: string[] }[] }>(shell, "/api/paypal/native-purchases?state=all")
  expect(after.items[0]).toMatchObject({ matching_state: "matched", cad_amount_cents: -1500 })
  expect(after.items[0].conditions).not.toContain("matching_needed")
  await shell.restartBackend()
  await page.reload()
  await expect(page.getByText("No PayPal purchase is waiting for an account charge.")).toBeVisible()
})

test("two qualifying charges, card imported before PayPal: choose the later one explicitly", async ({ shell }) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  await importCharges(shell, world, [
    { date: "2017-01-04", description: "Amex Harbor Cafe first", amount: "-13.60" },
    { date: "2017-01-05", description: "Amex Harbor Cafe second", amount: "-13.65" },
  ])
  await importPayPal(shell, world, purchaseRows())
  const purchase = await onlyPurchase(shell)
  const before = await candidatesFor(shell, purchase)
  expect(before.outcome).toMatchObject({ status: "review", reasons: ["multiple_qualifying_charges"] })
  await openMatching(page, url)
  const region = await reviewPurchase(page, "Fictional Harbor Cafe")
  await expect(page.getByText("2 charges qualify, so the app will not pick one for you.")).toBeVisible()
  const cards = region.getByRole("listitem")
  await expect(cards.nth(0)).toContainText("Amex Harbor Cafe first")
  await expect(cards.nth(0)).toContainText("Exactly the expected CAD 13.60")
  await expect(cards.nth(0)).toContainText("Within both automatic limits.")
  await expect(cards.nth(1)).toContainText("5¢ more than the expected CAD 13.60")
  await chooseCharge(page, /^Choose Fictional Amex CAD 13.65 on Jan 5, 2017/)
  await previewAndConfirm(page)
  await page.getByRole("button", { name: "Confirm match", exact: true }).click()
  await expect(page.getByRole("status").filter({ hasText: "Match saved" })).toBeFocused()
  const saved = await get<{ items: { cad_amount_cents: number | null; matching_state: string }[] }>(shell, "/api/paypal/native-purchases")
  expect(saved.items[0]).toMatchObject({ matching_state: "matched", cad_amount_cents: -1365 })
  const rows = await savedTransactions(shell)
  expect(rows.filter(row => row.description === "Amex Harbor Cafe first")).toHaveLength(1)
  expect((await candidatesFor(shell, purchase)).outcome.reasons).toEqual(["matched"])
})

test("one qualifying charge matches automatically in either import order and needs no review", async ({ shell }) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  await importPayPal(shell, world, purchaseRows({ id: "FICT-A", name: "Fictional Alpha Shop" }))
  await importCharges(shell, world, [{ date: "2017-01-04", description: "Amex Alpha Shop", amount: "-13.60" }])
  await importCharges(shell, world, [{ date: "2017-01-05", description: "Amex Beta Shop", amount: "-27.20" }])
  await importPayPal(shell, world, purchaseRows({ id: "FICT-B", name: "Fictional Beta Shop", amount: "20.00", date: "01/05/2017" }))
  const all = await get<{ items: { description: string; matching_state: string; cad_amount_cents: number | null }[] }>(shell, "/api/paypal/native-purchases")
  expect(all.items.map(item => [item.description, item.matching_state, item.cad_amount_cents]).sort()).toEqual([
    ["Fictional Alpha Shop", "matched", -1360], ["Fictional Beta Shop", "matched", -2720]])
  await openMatching(page, url)
  await expect(page.getByText("No PayPal purchase is waiting for an account charge.")).toBeVisible()
  await page.getByRole("button", { name: "All PayPal purchases", exact: true }).click()
  await expect(page.getByRole("heading", { name: "All PayPal purchases (2)" })).toBeVisible()
  await expect(page.getByText("Needs a category.")).toHaveCount(2)
  await expect(page.getByText(/Needs an account charge chosen/)).toHaveCount(0)
})

test("a protected charge needs explicit consent before it can be previewed", async ({ shell }) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  await importCharges(shell, world, [{ date: "2017-01-04", description: "Amex Harbor Cafe protected", amount: "-13.60" }])
  const rows = await savedTransactions(shell)
  const charge = rows.find(row => row.description === "Amex Harbor Cafe protected")!
  await updateReview(shell, charge, { kind: "expense", category: "Dining" })
  await importPayPal(shell, world, purchaseRows())
  const purchase = await onlyPurchase(shell)
  const before = await candidatesFor(shell, purchase)
  expect(before.outcome.reasons).toEqual(["protected_charge"])
  await openMatching(page, url)
  await reviewPurchase(page, "Fictional Harbor Cafe")
  await expect(page.getByText(/carries a protected decision, which needs your explicit consent/)).toBeVisible()
  await expect(page.getByText("You already made a decision on this Fictional Amex charge.")).toBeVisible()
  await chooseCharge(page, /^Choose Fictional Amex CAD 13.60/)
  const previewButton = page.getByRole("button", { name: "Preview what changes", exact: true })
  await expect(previewButton).toBeDisabled()
  await page.getByRole("checkbox", { name: /Replace my earlier decision/ }).check()
  await previewAndConfirm(page)
  await expect(page.getByRole("region", { name: "What changes if you confirm" })).toContainText("replacing the decision you made earlier")
  await page.getByRole("checkbox", { name: /Replace my earlier decision/ }).uncheck()
  await expect(page.getByRole("region", { name: "What changes if you confirm" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Confirm match", exact: true })).toHaveCount(0)
})

async function startPreview(page: Page, url: string, charge: RegExp) {
  await openMatching(page, url)
  await reviewPurchase(page, "Fictional Harbor Cafe")
  await chooseCharge(page, charge)
  await previewAndConfirm(page)
}

test("a later import during review invalidates the preview, on refresh and on confirm", async ({ shell }) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  await importPayPal(shell, world, purchaseRows())
  await importCharges(shell, world, [{ date: "2017-01-04", description: "Amex Harbor Cafe order", amount: "-15.00" }])
  const purchase = await onlyPurchase(shell)
  const chosen = /^Choose Fictional Amex CAD 15.00/
  await startPreview(page, url, chosen)
  await importCharges(shell, world, [{ date: "2017-01-04", description: "Amex Harbor Cafe extra", amount: "-14.50" }])
  await page.getByRole("button", { name: "Refresh charges", exact: true }).click()
  await expect(page.getByText(/The charges changed after you previewed. The earlier preview and confirmation were discarded/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Confirm match", exact: true })).toHaveCount(0)
  await expect(page.getByRole("heading", { name: /^Your choice: Fictional Amex CAD 15.00/ })).toBeVisible()
  await expect(page.getByRole("list").filter({ hasText: "Amex Harbor Cafe extra" })).toBeVisible()
  await previewAndConfirm(page)
  await importCharges(shell, world, [{ date: "2017-01-04", description: "Amex Harbor Cafe third", amount: "-16.00" }])
  await page.getByRole("button", { name: "Confirm match", exact: true }).click()
  await expect(page.getByText(/This match was not accepted. A new import/)).toBeVisible()
  expect((await onlyPurchase(shell)).matching_state).toBe("open")
  await expect(page.getByRole("list").filter({ hasText: "Amex Harbor Cafe third" })).toBeVisible()
  expect((await candidatesFor(shell, purchase)).total).toBe(3)
})

test("restoring a backup invalidates an earlier preview", async ({ shell }) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  await importPayPal(shell, world, purchaseRows())
  await importCharges(shell, world, [{ date: "2017-01-04", description: "Amex Harbor Cafe order", amount: "-15.00" }])
  const backup = await (await shell.api.post(`${url}/api/backups`, { headers: { Origin: url }, data: {} })).json() as { download_token: string }
  const bytes = await (await shell.api.get(`${url}/api/backups/download?token=${backup.download_token}`)).body()
  await startPreview(page, url, /^Choose Fictional Amex CAD 15.00/)
  const restorePreview = await (await shell.api.post(`${url}/api/restore/preview`, { headers: { Origin: url }, data: { package_base64: bytes.toString("base64") } })).json() as { preview_token: string }
  const restored = await shell.api.post(`${url}/api/restore`, { headers: { Origin: url }, data: { preview_token: restorePreview.preview_token, operation_id: key(), confirm: true } })
  expect(restored.ok(), await restored.text()).toBe(true)
  await page.getByRole("button", { name: "Confirm match", exact: true }).click()
  await expect(page.getByText(/This match was not accepted/)).toBeVisible()
  expect((await onlyPurchase(shell)).matching_state).toBe("open")
})

test("a later import that qualifies matches the purchase on its own and clears a stale choice", async ({ shell }) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  await importPayPal(shell, world, purchaseRows())
  await importCharges(shell, world, [{ date: "2017-01-04", description: "Amex Harbor Cafe order", amount: "-15.00" }])
  await startPreview(page, url, /^Choose Fictional Amex CAD 15.00/)
  await importCharges(shell, world, [{ date: "2017-01-04", description: "Amex Harbor Cafe exact", amount: "-13.90" }])
  expect((await onlyPurchase(shell)).matching_state).toBe("matched")
  await page.getByRole("button", { name: "Refresh charges", exact: true }).click()
  await expect(page.getByText("Fictional Amex CAD 15.00 on Jan 4, 2017, Amex Harbor Cafe order is no longer a candidate, so your choice was cleared.")).toBeVisible()
  await expect(page.getByText("This PayPal purchase is already matched to an account charge. Nothing is left to choose.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Confirm match", exact: true })).toHaveCount(0)
})

test("lost reply: the confirmed match stays locked across navigation until the exact operation is read", async ({ shell }) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  await importPayPal(shell, world, purchaseRows())
  await importCharges(shell, world, [{ date: "2017-01-04", description: "Amex Harbor Cafe order", amount: "-15.00" }])
  await startPreview(page, url, /^Choose Fictional Amex CAD 15.00/)
  let writes = 0
  await page.route("**/api/paypal/currency-match", async route => {
    writes++
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    await route.abort("failed")
  })
  await page.getByRole("button", { name: "Confirm match", exact: true }).click()
  const status = page.getByRole("alert", { name: "PayPal charge match status" })
  await expect(status).toContainText("The outcome of this match is unknown")
  await expect(status).toContainText("Fictional Amex CAD 15.00 on Jan 4, 2017 (Amex Harbor Cafe order)")
  expect(writes).toBe(1)
  await page.getByRole("link", { name: "Overview", exact: true }).click()
  await expect(status).toBeVisible()
  await page.getByRole("link", { name: "Review", exact: true }).click()
  await expect(status).toBeVisible()
  await expect(page.getByRole("button", { name: "Confirm match", exact: true })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Clear my choice", exact: true })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Preview what changes", exact: true })).toBeDisabled()
  await expect(page.getByRole("checkbox", { name: "I confirm this match as previewed above." })).toBeDisabled()
  await expect(page.getByLabel("Category for Fictional Harbor Cafe")).toBeDisabled()
  await page.unroute("**/api/paypal/currency-match")
  await status.getByRole("button", { name: "Check exact match operation", exact: true }).click()
  await expect(page.getByRole("status").filter({ hasText: "Match saved" })).toBeVisible()
  await expect(status).toHaveCount(0)
  expect(writes).toBe(1)
  expect((await onlyPurchase(shell)).matching_state).toBe("matched")
})

test("lost reply with nothing saved: the exact operation is absent and the choice is kept without replay", async ({ shell }) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  await importPayPal(shell, world, purchaseRows())
  await importCharges(shell, world, [{ date: "2017-01-04", description: "Amex Harbor Cafe order", amount: "-15.00" }])
  await startPreview(page, url, /^Choose Fictional Amex CAD 15.00/)
  let writes = 0
  await page.route("**/api/paypal/currency-match", async route => { writes++; await route.abort("failed") })
  await page.getByRole("button", { name: "Confirm match", exact: true }).click()
  const status = page.getByRole("alert", { name: "PayPal charge match status" })
  await expect(status).toContainText("outcome of this match is unknown")
  await status.getByRole("button", { name: "Check exact match operation", exact: true }).click()
  await expect(page.getByText(/The server has no record of that operation, so nothing was saved. Your choice is kept/)).toBeVisible()
  expect(writes).toBe(1)
  expect((await onlyPurchase(shell)).matching_state).toBe("open")
  await expect(page.getByRole("heading", { name: /^Your choice: Fictional Amex CAD 15.00/ })).toBeVisible()
  await expect(page.getByRole("button", { name: "Confirm match", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Preview what changes", exact: true })).toBeEnabled()
})

test("a charge in the purchase's own currency clears matching but keeps the missing CAD value visible", async ({ shell }, info) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  const usdCard = await addUsdCard(shell)
  await importPayPal(shell, world, purchaseRows())
  await importUsdCharges(shell, usdCard, [{ date: "2017-01-04", description: "USD card Harbor Cafe", amount: "-11.00" }])
  const purchase = await onlyPurchase(shell)
  expect(purchase.conditions).toContain("matching_needed")
  await openMatching(page, url)
  const region = await reviewPurchase(page, "Fictional Harbor Cafe")
  await expect(region.getByRole("listitem").first()).toContainText("Fictional USD card charge of USD 11.00 on Jan 4, 2017")
  await expect(region.getByRole("listitem").first()).toContainText("USD 1.00 more than the expected USD 10.00")
  await expect(region.getByRole("listitem").first()).toContainText("USD card Harbor Cafe")
  await region.getByRole("listitem").first().getByText("Original source row").click()
  await expect(region.getByRole("listitem").first()).toContainText("Unchanged original cells")
  await expect(region.getByRole("listitem").first()).toContainText("Fictional USD card bills in the purchase currency, so nothing is converted")
  await chooseCharge(page, /^Choose Fictional USD card USD 11.00/)
  await previewAndConfirm(page)
  const effects = page.getByRole("region", { name: "What changes if you confirm" })
  await expect(effects).toContainText("does not give the purchase a CAD value")
  await expect(effects).toContainText("Clears: Needs an account charge chosen")
  await expect(effects).toContainText("Still open afterwards: CAD value unavailable")
  await page.getByRole("button", { name: "Confirm match", exact: true }).click()
  await expect(page.getByText(/The purchase still has no CAD value. Fictional USD card was charged in USD/)).toBeVisible()
  const after = await onlyPurchase(shell)
  expect(after.cad_amount_cents).toBeNull()
  expect(after.conditions).toContain("cad_value_unavailable")
  expect(after.conditions).not.toContain("matching_needed")
  await page.getByRole("button", { name: /^Notifications/ }).click()
  const tray = page.getByRole("region", { name: "PayPal processing problems", exact: true })
  await expect(tray).toContainText("CAD value unavailable. The purchase itself is recognized.")
  await expect(tray).toContainText("Choosing a charge cannot fix this on its own")
  await expect(tray.getByRole("region", { name: "PayPal purchases needing action" })).toContainText("needs a category")
  await expect(tray.getByRole("region", { name: "PayPal purchases needing action" })).not.toContainText("Waiting for you to choose an account charge")
  await page.screenshot({ path: info.outputPath("fictional-matching-notifications-usd-1440.png") })
  await tray.getByRole("link", { name: "See purchases without a CAD value" }).click()
  await expect(page.getByRole("heading", { name: "CAD value unavailable (1)" })).toBeVisible()
  await expect(page.getByText(/matching a CAD charge supplies the amount, matching a charge in the purchase's own currency does not/)).toBeVisible()
})

test("selection intent, a category draft and the open purchase survive navigation; the category saves once and survives restart", async ({ shell }) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  await importPayPal(shell, world, purchaseRows())
  await importCharges(shell, world, [{ date: "2017-01-04", description: "Amex Harbor Cafe order", amount: "-15.00" }])
  const purchase = await onlyPurchase(shell)
  expect(purchase.conditions).toEqual(["category_review", "matching_needed", "cad_value_unavailable"])
  const writes: string[] = []
  let candidateReads = 0
  page.on("request", request => {
    if (request.method() === "POST") writes.push(new URL(request.url()).pathname)
    if (request.url().includes("/api/paypal/currency-candidates")) candidateReads++
  })
  await openMatching(page, url)
  await reviewPurchase(page, "Fictional Harbor Cafe")
  await chooseCharge(page, /^Choose Fictional Amex CAD 15.00/)
  await page.getByLabel("Category for Fictional Harbor Cafe").selectOption("Dining")
  const readsBefore = candidateReads
  await page.getByRole("link", { name: "Overview", exact: true }).click()
  await page.getByRole("link", { name: "Transactions", exact: true }).click()
  await page.getByRole("link", { name: "Review", exact: true }).click()
  await expect(page.getByRole("button", { name: "PayPal purchases", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByRole("heading", { name: "Match Fictional Harbor Cafe" })).toBeVisible()
  await expect(page.getByRole("heading", { name: /^Your choice: Fictional Amex CAD 15.00/ })).toBeVisible()
  await expect(page.getByLabel("Category for Fictional Harbor Cafe")).toHaveValue("Dining")
  await expect.poll(() => candidateReads).toBeGreaterThan(readsBefore)
  expect(writes).toEqual([])
  await page.getByRole("button", { name: "Save category", exact: true }).click()
  await expect(page.getByText("Saved Dining for Fictional Harbor Cafe. No rule was learned.")).toBeVisible()
  expect(writes).toEqual(["/api/paypal/native-purchases/category"])
  expect((await onlyPurchase(shell)).conditions).not.toContain("category_review")
  await shell.restartBackend()
  await page.reload()
  await openMatching(page, url, "all")
  await reviewPurchase(page, "Fictional Harbor Cafe")
  await expect(page.getByLabel("Category for Fictional Harbor Cafe")).toHaveValue("Dining")
  await expect(page.getByRole("heading", { name: /^Your choice:/ })).toHaveCount(0)
  await chooseCharge(page, /^Choose Fictional Amex CAD 15.00/)
  await previewAndConfirm(page)
  await page.getByRole("button", { name: "Confirm match", exact: true }).click()
  await expect(page.getByRole("status").filter({ hasText: "Match saved" })).toBeFocused()
  const rows = await savedTransactions(shell)
  expect(rows.filter(row => row.description === "Fictional Harbor Cafe" && row.category === "Dining")).toHaveLength(1)
  expect(rows.filter(row => row.amount_cents === -1500 && row.transaction_type === "expense")).toHaveLength(1)
  expect(rows.find(row => row.description === "Amex Harbor Cafe order")).toMatchObject({ transaction_type: "paypal_transfer", paypal_transfer_status: "matched" })
})

test("lost category reply stays locked until the exact operation is read", async ({ shell }) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  await importPayPal(shell, world, purchaseRows())
  await openMatching(page, url, "review")
  await reviewPurchase(page, "Fictional Harbor Cafe")
  await page.getByLabel("Category for Fictional Harbor Cafe").selectOption("Groceries")
  let writes = 0
  await page.route("**/api/paypal/native-purchases/category", async route => { writes++; await (await route.fetch()).ok(); await route.abort("failed") })
  await page.getByRole("button", { name: "Save category", exact: true }).click()
  const status = page.getByRole("alert", { name: "PayPal purchase category status" })
  await expect(status).toContainText("unknown outcome")
  await page.getByRole("link", { name: "Overview", exact: true }).click()
  await expect(status).toBeVisible()
  await page.unroute("**/api/paypal/native-purchases/category")
  await status.getByRole("button", { name: "Check exact category operation" }).click()
  await expect(status).toHaveCount(0)
  expect(writes).toBe(1)
  expect((await get<{ items: { category: string }[] }>(shell, "/api/paypal/native-purchases")).items[0].category).toBe("Groceries")
})

test("keyboard, 44px targets, scrolling, zoom and both themes across 320, 768 and 1440 widths", async ({ shell }, info) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  await importPayPal(shell, world, purchaseRows())
  await importCharges(shell, world, [
    { date: "2017-01-04", description: "Amex Harbor Cafe order with a deliberately long statement description that has to wrap on narrow screens", amount: "-15.00" },
    { date: "2017-01-03", description: "Amex Harbor Cafe day before", amount: "-16.00" },
    { date: "2017-01-05", description: "Amex Harbor Cafe day after", amount: "-17.25" },
    { date: "2017-01-06", description: "Amex Harbor Cafe two days after", amount: "-14.10" },
    { date: "2017-01-03", description: "Amex Harbor Cafe another", amount: "-21.00" },
    { date: "2017-01-05", description: "Amex Harbor Cafe fifth", amount: "-30.00" },
  ])
  await openMatching(page, url)
  const region = await reviewPurchase(page, "Fictional Harbor Cafe")
  const matching = page.getByRole("region", { name: "Match Fictional Harbor Cafe" })
  await expect(region.getByRole("listitem")).toHaveCount(6)
  // Keyboard: reach the first Choose button with Tab and activate it with Enter, then preview and confirm with Space.
  const first = region.getByRole("listitem").first().getByRole("button", { name: /^(Choose|Chosen) / })
  await tabTo(page, first)
  await page.keyboard.press("Enter")
  await expect(first).toHaveAttribute("aria-pressed", "true")
  const preview = page.getByRole("button", { name: "Preview what changes", exact: true })
  await tabTo(page, preview)
  await page.keyboard.press("Enter")
  const confirm = page.getByRole("checkbox", { name: "I confirm this match as previewed above." })
  await expect(confirm).toBeVisible()
  await expect(page.getByRole("heading", { name: "Preview for your choice" })).toBeFocused()
  await tabTo(page, confirm)
  await page.keyboard.press("Space")
  await expect(confirm).toBeChecked()
  // Scroll region is keyboard reachable.
  await tabTo(page, region)
  await page.keyboard.press("End")
  expect(await region.evaluate(element => element.scrollTop + element.clientHeight >= element.scrollHeight - 1)).toBe(true)

  for (const [width, height, zoom] of [[1440, 900, 1], [768, 900, 1], [320, 800, 1], [768, 900, 2]] as const) {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height })
      await page.evaluate(value => { document.documentElement.style.zoom = String(value) }, zoom)
      await page.emulateMedia({ colorScheme })
      await expectNoPageOverflow(page)
      for (const control of await matching.getByRole("button").all()) if (await control.isVisible()) await expectTapTarget(control)
      for (const control of await matching.getByRole("checkbox").all()) await expectTapTarget(control.locator("xpath=ancestor::label"))
      const box = await region.boundingBox()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1)
      const scrollable = await region.evaluate(element => ({ clipped: element.scrollHeight > element.clientHeight, bound: getComputedStyle(element).maxBlockSize }))
      expect(scrollable.bound).not.toBe("none")
      await matching.scrollIntoViewIfNeeded()
      await page.screenshot({ path: info.outputPath(`fictional-matching-review-${width}x${height}${zoom === 2 ? "-200-percent" : ""}-${colorScheme}.png`) })
    }
  }
  await page.evaluate(() => { document.documentElement.style.zoom = "1" })
  await page.setViewportSize({ width: 1440, height: 900 })
})

test("Notifications lists purchases waiting for a charge, reads current state, and opens the purchase in Review", async ({ shell }, info) => {
  const { page, productionUrl: url } = shell
  const world = await seedWorld(shell)
  await importPayPal(shell, world, purchaseRows())
  await importCharges(shell, world, [{ date: "2017-01-04", description: "Amex Harbor Cafe order", amount: "-15.00" }])
  const writes: string[] = []
  page.on("request", request => { if (request.method() === "POST") writes.push(request.url()) })
  await page.goto(`${url}/#overview`)
  await page.getByRole("button", { name: /^Notifications/ }).click()
  const tray = page.getByRole("region", { name: "PayPal processing problems", exact: true })
  const section = tray.getByRole("region", { name: "PayPal purchases needing action" })
  await expect(section).toContainText("Waiting for you to choose an account charge (1)")
  await expect(section).toContainText("1 PayPal purchase needs a category")
  for (const [width, scheme] of [[1440, "light"], [320, "dark"]] as const) {
    await page.setViewportSize({ width, height: 800 })
    await page.emulateMedia({ colorScheme: scheme })
    await expectNoPageOverflow(page)
    for (const link of await section.getByRole("link").all()) await expectTapTarget(link)
    await page.screenshot({ path: info.outputPath(`fictional-matching-notifications-${width}-${scheme}.png`) })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await section.getByRole("link", { name: /^Choose the charge for Fictional Harbor Cafe, USD 10.00 on Jan 4, 2017/ }).click()
  await expect(page.getByRole("heading", { name: "Match Fictional Harbor Cafe" })).toBeFocused()
  await expect(page.getByRole("region", { name: "Ranked account charges", exact: true }).getByRole("listitem")).toHaveCount(1)
  expect(writes).toEqual([])
  await page.getByRole("button", { name: /^Notifications/ }).click()
  await page.getByRole("link", { name: "Inspect retained group" }).click()
  await expect(page.getByRole("heading", { name: "Retained PayPal group", exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Review matching for Fictional Harbor Cafe" })).toBeVisible()
  expect(writes).toEqual([])
})
