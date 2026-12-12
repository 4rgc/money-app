import { expect, test } from "./fixtures"

test("the inbox lists fictional questions by impact, postpones one and writes nothing", async ({ shell }) => {
  await shell.seedInbox()
  await shell.seedLegacyPayPal()
  const writes: string[] = []
  shell.page.on("request", request => { if (request.method() !== "GET") writes.push(`${request.method()} ${request.url()}`) })
  await shell.page.goto(`${shell.productionUrl}/#inbox`)
  await expect(shell.page.getByRole("heading", { name: "Inbox", exact: true, level: 1 })).toBeVisible()
  await expect(shell.page.getByRole("status").filter({ hasText: "questions open" })).toHaveText("4 questions open.")
  await expect(shell.page.getByRole("link", { name: /^Inbox/ }).first()).toContainText("4")

  const titles = shell.page.getByRole("article").getByRole("heading", { level: 2 })
  await expect(titles).toHaveText([
    "What category is Fictional Pottery?", "We couldn't read this PayPal activity",
    "What category is Fictional Bookshop?", "What category is Fictional Kiosk?"])
  const pottery = shell.page.getByRole("article", { name: "What category is Fictional Pottery?" })
  await expect(pottery).toContainText("Settles 3 transactions, $53.55")
  await expect(shell.page.getByRole("article", { name: "We couldn't read this PayPal activity" })).toContainText("Keeps 2 PayPal rows out of your totals")

  await pottery.getByRole("button", { name: "Later" }).click()
  await expect(titles.last()).toHaveText("What category is Fictional Pottery?")
  await expect(pottery.getByRole("button", { name: "Postponed" })).toBeDisabled()

  expect(writes).toEqual([])
})

test("an unreadable group shows its rows in plain words and the parser reason on request", async ({ shell }) => {
  await shell.seedLegacyPayPal()
  await shell.page.goto(`${shell.productionUrl}/#inbox`)
  const card = shell.page.getByRole("article", { name: "We couldn't read this PayPal activity" })
  await expect(card).toContainText("Express Checkout Payment · Fictional Hazel goods · -13.17 CAD · Completed")
  await expect(card).toContainText("General Authorization · Fictional Hazel goods")
  const reason = card.getByText("Unsupported legacy authorization combination.")
  await expect(reason).toBeHidden()
  await card.getByText("Why can't the app read this?").click()
  await expect(reason).toBeVisible()
})

test("the phone layout keeps every card inside the viewport", async ({ shell }) => {
  await shell.seedInbox()
  await shell.seedLegacyPayPal()
  await shell.page.setViewportSize({ width: 375, height: 800 })
  await shell.page.goto(`${shell.productionUrl}/#inbox`)
  await expect(shell.page.getByRole("article")).toHaveCount(4)
  const overflow = await shell.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
  for (const button of await shell.page.getByRole("button", { name: "Later" }).all())
    expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
})
