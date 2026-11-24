import { expect, test } from "./fixtures"
import type { APIRequestContext, Page } from "@playwright/test"

type Group = {
  id: string
  revision: number
  proposed_category: string | null
}

type Workspace = { api: APIRequestContext; page: Page; productionUrl: string }

async function settleRegion(region: import("@playwright/test").Locator) {
  await region.scrollIntoViewIfNeeded()
  await region.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
}

async function post(shell: Workspace, path: string, data: unknown) {
  const response = await shell.api.post(`${shell.productionUrl}${path}`, {
    headers: { Origin: shell.productionUrl },
    data,
  })
  expect(response.ok(), await response.text()).toBe(true)
  return response.json()
}

async function categorize(shell: Workspace) {
  await shell.page.goto(`${shell.productionUrl}/#review`)
  await shell.page.getByRole("button", { name: "Run local categorization" }).click()
  await expect(shell.page.getByText(/Categorization complete\./)).toBeVisible({ timeout: 30_000 })
}

test("many saved rules stay bounded and keep their scroll position while selection and drafts change", async ({ shell }) => {
  const descriptions = Array.from({ length: 24 }, (_, index) =>
    `Fictional bounded merchant ${String(index + 1).padStart(2, "0")} Northstar`);
  await shell.seedReviewTransactions(descriptions)
  await categorize(shell)

  const pendingResponse = await shell.api.get(
    `${shell.productionUrl}/api/categorization/groups?source=ledger&status=pending&offset=0&limit=100`,
  )
  expect(pendingResponse.ok()).toBe(true)
  const pending = await pendingResponse.json() as { groups: Group[] }
  expect(pending.groups).toHaveLength(descriptions.length)
  await post(shell, "/api/categorization/approve", {
    source: "ledger",
    learn: true,
    match_scope: "exact",
    selections: pending.groups.map(group => ({
      group_id: group.id,
      revision: group.revision,
      kind: "expense",
      category: group.proposed_category ?? "Other",
    })),
  })

  const savedResponse = await shell.api.get(
    `${shell.productionUrl}/api/categorization/rules?source=ledger`,
  )
  expect(savedResponse.ok()).toBe(true)
  const saved = await savedResponse.json() as { rules: { id: number; core: string }[] }
  expect(saved.rules.length).toBeGreaterThan(10)

  await shell.page.goto(`${shell.productionUrl}/#rules`)
  const parent = shell.page.getByRole("region", { name: "Saved rules", exact: true })
  const results = shell.page.getByRole("region", { name: "Saved rule results", exact: true })
  await expect(results.getByRole("listitem")).toHaveCount(saved.rules.length)
  await settleRegion(results)
  const geometry = await results.evaluate(element => ({
    client: element.clientHeight,
    scroll: element.scrollHeight,
  }))
  expect(geometry.scroll).toBeGreaterThan(geometry.client)
  await expect(shell.page.getByRole("searchbox", { name: "Search rules", exact: true })).toBeVisible()

  await results.focus()
  await shell.page.keyboard.press("End")
  await shell.page.keyboard.press("PageUp")
  const selectedRule = results.getByRole("listitem").nth(10).getByRole("button")
  await selectedRule.scrollIntoViewIfNeeded()
  await expect(selectedRule).toBeInViewport()
  const selectedCore = await selectedRule.locator("span").first().innerText()
  const before = await results.evaluate(element => element.scrollTop)
  expect(before).toBeGreaterThan(0)
  await selectedRule.click()
  await expect(shell.page.getByRole("region", { name: "Rule details", exact: true })).toContainText(selectedCore)
  await expect.poll(() => results.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  expect(Math.abs(await results.evaluate(element => element.scrollTop) - before)).toBeLessThanOrEqual(4)
  await shell.page.getByRole("button", { name: "Change category", exact: true }).click()
  const category = shell.page.getByRole("combobox", { name: "New category", exact: true })
  await category.click()
  await shell.page.getByRole("option", { name: "Health", exact: true }).click()
  await expect(category).toContainText("Health")
  expect(Math.abs(await results.evaluate(element => element.scrollTop) - before)).toBeLessThanOrEqual(4)
  await expect(parent.getByLabel("Search rules", { exact: true })).toBeVisible()
})

test("review group results scroll internally while a queue draft changes", async ({ shell }) => {
  const queueDescriptions = Array.from({ length: 24 }, (_, index) =>
    `Fictional queue merchant ${String(index + 1).padStart(2, "0")}`);
  await shell.seedReviewTransactions(queueDescriptions)
  await shell.page.setViewportSize({ width: 320, height: 800 })
  await categorize(shell)

  const queue = shell.page.getByRole("region", { name: "Review groups", exact: true })
  await expect(queue.getByRole("button", { name: /Fictional queue merchant/ })).toHaveCount(20)
  await settleRegion(queue)
  const queueGeometry = await queue.evaluate(element => ({
    client: element.clientHeight,
    scroll: element.scrollHeight,
  }))
  expect(queueGeometry.scroll).toBeGreaterThan(queueGeometry.client)
  await expect(shell.page.getByRole("button", { name: "Next", exact: true })).toBeVisible()

  await queue.focus()
  await shell.page.keyboard.press("End")
  await shell.page.keyboard.press("PageUp")
  const editedGroup = queue.getByRole("button").nth(10)
  await editedGroup.scrollIntoViewIfNeeded()
  await expect(editedGroup).toBeInViewport()
  const beforeDraft = await queue.evaluate(element => element.scrollTop)
  await editedGroup.click()
  const category = shell.page.getByRole("combobox", { name: "Category", exact: true })
  await category.click()
  await shell.page.getByRole("option", { name: "Health", exact: true }).click()
  await expect(category).toContainText("Health")
  expect(beforeDraft).toBeGreaterThan(0)
  expect(Math.abs(await queue.evaluate(element => element.scrollTop) - beforeDraft)).toBeLessThanOrEqual(4)
})

test("purchase rows scroll internally while pagination stays outside the bounded list", async ({ shell }) => {
  const purchaseDescription = "Fictional repeated merchant purchase"
  await shell.seedReviewTransactions(Array.from({ length: 24 }, () => purchaseDescription))
  await shell.page.setViewportSize({ width: 320, height: 800 })
  await categorize(shell)
  await shell.page.getByRole("button", { name: new RegExp(purchaseDescription) }).click()
  await shell.page.getByText("View 24 transactions", { exact: true }).click()
  const purchases = shell.page.getByRole("region", { name: "Purchases in this group", exact: true })
  await expect(purchases.getByRole("listitem")).toHaveCount(20)
  await settleRegion(purchases)
  const purchaseGeometry = await purchases.evaluate(element => ({
    client: element.clientHeight,
    scroll: element.scrollHeight,
  }))
  expect(purchaseGeometry.scroll).toBeGreaterThan(purchaseGeometry.client)
  await purchases.focus()
  await shell.page.keyboard.press("End")
  await expect(purchases.getByRole("listitem").last()).toBeInViewport()
  await expect(shell.page.getByRole("button", { name: "Next transactions", exact: true })).toBeVisible()
})
