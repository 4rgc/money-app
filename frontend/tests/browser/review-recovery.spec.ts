import { test, expect } from "./fixtures"
import type { APIRequestContext } from "@playwright/test"

type PersistedGroup = {
  id: string
  description: string
  revision: number
  status: string
}

type GroupPage = { groups: PersistedGroup[]; total: number }

const groupsUrl = (source: "ledger" | "samples", status = "pending") =>
  `/api/categorization/groups?source=${source}&status=${status}&offset=0&limit=100`

async function readGroups(
  shell: { productionUrl: string; api: APIRequestContext },
  source: "ledger" | "samples",
  status = "pending",
) : Promise<GroupPage> {
  const response = await shell.api.get(`${shell.productionUrl}${groupsUrl(source, status)}`)
  return await response.json() as GroupPage
}

test.describe("Review recovery — persisted fictional workspace", () => {
  test.use({ sampleDescriptions: ["Fictional coffee purchase"] })

  test("a delayed ledger approval cannot overwrite or misreport the active sample workspace", async ({ shell }) => {
    await shell.seedReviewTransactions(["Fictional coffee purchase"])
    await shell.page.goto(`${shell.productionUrl}/#review`)
    await shell.page.getByRole("button", { name: "Run local categorization" }).click()
    await expect(shell.page.getByRole("heading", { name: "Fictional coffee purchase" })).toBeVisible({ timeout: 15_000 })

    let approveCount = 0
    let committed!: () => void
    let release!: () => void
    const committedOnServer = new Promise<void>((resolve) => { committed = resolve })
    const releaseResponse = new Promise<void>((resolve) => { release = resolve })
    await shell.page.route("**/api/categorization/approve", async (route) => {
      approveCount += 1
      const response = await route.fetch()
      committed()
      await releaseResponse
      await route.fulfill({ response })
    })
    await shell.page.getByRole("button", { name: "Confirm this group" }).last().click()
    await committedOnServer

    await shell.page.getByRole("combobox", { name: "Review source" }).click()
    await shell.page.getByRole("option", { name: "Prepared samples" }).click()
    await shell.page.getByRole("button", { name: "Run local categorization" }).click()
    await expect(shell.page.getByRole("heading", { name: "Fictional coffee purchase" })).toBeVisible({ timeout: 15_000 })
    await expect(shell.page.getByRole("checkbox", { name: "Learn category judgments for this prepared sample hash" })).toBeChecked()
    await expect(shell.page.getByRole("checkbox", { name: /Also reuse for explicit whole-token merchant branches/ })).not.toBeChecked()
    await shell.page.getByRole("combobox", { name: "Category judgment" }).click()
    await shell.page.getByRole("option", { name: "Health" }).click()
    await shell.page.getByRole("checkbox", { name: "Select Fictional coffee purchase" }).check()

    release()
    await expect(shell.page.getByRole("button", { name: "Confirm this group" }).last()).toBeEnabled()
    await expect(shell.page.getByRole("combobox", { name: "Category judgment" })).toContainText("Health")
    await expect(shell.page.getByRole("checkbox", { name: "Select Fictional coffee purchase" })).toBeChecked()
    await expect(shell.page.getByText("Confirmation complete", { exact: true })).toHaveCount(0)
    expect(approveCount).toBe(1)

    const ledger = await shell.api.get(`${shell.productionUrl}/api/transactions`)
    expect((await ledger.json())[0]).toMatchObject({
      description: "Fictional coffee purchase",
      kind: "expense",
      category: "Dining",
      amount_cents: -425,
    })
    expect((await readGroups(shell, "samples")).total).toBe(1)
  })

  test("lost approval reply stays blocked through failed reconciliation and resolves only from approved status", async ({ shell }) => {
    await shell.seedReviewTransactions(["Fictional lost-reply coffee"])
    await shell.page.goto(`${shell.productionUrl}/#review`)
    await shell.page.getByRole("button", { name: "Run local categorization" }).click()
    await expect(shell.page.getByRole("heading", { name: "Fictional lost-reply coffee" })).toBeVisible({ timeout: 15_000 })

    let approveCount = 0
    await shell.page.route("**/api/categorization/approve", async (route) => {
      approveCount += 1
      await route.fetch()
      await route.abort("failed")
    })
    let failApprovedRead = true
    let failedAllReads = 0
    let successfulAllReads = 0
    const allReadUrls: string[] = []
    await shell.page.route("**/api/categorization/groups**", async (route) => {
      const url = new URL(route.request().url())
      if (url.searchParams.get("source") === "ledger" && url.searchParams.get("status") === "all") {
        allReadUrls.push(url.toString())
        if (failApprovedRead) {
          failApprovedRead = false
          failedAllReads += 1
          await route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"fictional read failure"}' })
          return
        }
        successfulAllReads += 1
      }
      await route.continue()
    })

    await shell.page.getByRole("button", { name: "Confirm this group" }).last().click()
    await expect(shell.page.getByRole("button", { name: "Reload saved state" })).toBeVisible()
    await expect(shell.page.getByRole("button", { name: "Confirm this group" }).last()).toBeDisabled()
    expect(approveCount).toBe(1)

    await shell.page.getByRole("button", { name: "Reload saved state" }).click()
    await expect(shell.page.getByText("Could not reload all saved groups. The outcome remains unknown; do not confirm again.", { exact: true })).toBeVisible()
    await expect(shell.page.getByRole("button", { name: "Reload saved state" })).toBeVisible()
    await expect(shell.page.getByRole("button", { name: "Confirm this group" }).last()).toBeDisabled()
    expect(approveCount).toBe(1)
    expect(failedAllReads).toBe(1)

    const persisted = await readGroups(shell, "ledger", "approved")
    expect(persisted.groups).toHaveLength(1)
    expect(persisted.groups[0].description).toBe("Fictional lost-reply coffee")
    await shell.page.getByRole("button", { name: "Reload saved state" }).click()
    await expect(shell.page.getByText("Groups are already reviewed. Loaded current saved state; the original request was not replayed.")).toBeVisible()
    await expect(shell.page.getByRole("button", { name: "Reload saved state" })).toHaveCount(0)
    expect(failedAllReads).toBe(1)
    expect(successfulAllReads).toBe(1)
    expect(allReadUrls.length).toBeGreaterThanOrEqual(2)
    expect(approveCount).toBe(1)
    const transaction = (await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json())[0]
    expect(transaction).toMatchObject({ category: "Dining", amount_cents: -425 })
  })

  test("a newer edit made during a delayed approval remains visible after the submitted edit saves", async ({ shell }) => {
    await shell.seedReviewTransactions(["Fictional in-flight edit cafe"])
    await shell.page.goto(`${shell.productionUrl}/#review`)
    await shell.page.getByRole("button", { name: "Run local categorization" }).click()
    await expect(shell.page.getByRole("heading", { name: "Fictional in-flight edit cafe" })).toBeVisible({ timeout: 15_000 })
    await shell.page.getByRole("combobox", { name: "Category" }).click()
    await shell.page.getByRole("option", { name: "Health" }).click()

    let requestReached!: () => void
    let release!: () => void
    const reached = new Promise<void>((resolve) => { requestReached = resolve })
    const hold = new Promise<void>((resolve) => { release = resolve })
    let approvals = 0
    await shell.page.route("**/api/categorization/approve", async (route) => {
      approvals += 1
      requestReached()
      await hold
      const response = await route.fetch()
      await route.fulfill({ response })
    })
    await shell.page.getByRole("button", { name: "Confirm this group" }).last().click()
    await reached
    await shell.page.getByRole("combobox", { name: "Category" }).click()
    await shell.page.getByRole("option", { name: "Home" }).click()
    release()

    await expect(shell.page.getByText(/1 directly confirmed/)).toBeVisible()
    expect(approvals).toBe(1)
    const transaction = (await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json())[0]
    expect(transaction.category).toBe("Health")
    const retained = shell.page.getByRole("region", { name: "Newer unsaved choices" })
    await expect(retained.getByText("Home", { exact: true })).toBeVisible()
    await expect(retained.getByText("Health", { exact: true })).toBeVisible()
    await expect(retained.getByText(/later choices are still unsaved/)).toBeVisible()
    await shell.page.goto(`${shell.productionUrl}/#transactions`)
    await shell.page.goto(`${shell.productionUrl}/#review`)
    await expect(retained.getByText("Home", { exact: true })).toBeVisible()
    await expect(retained.getByRole("button", { name: "Confirm this group" })).toHaveCount(0)
  })

  test("the provider operation lock survives route unmount while approval is in flight", async ({ shell }) => {
    await shell.seedReviewTransactions(["Fictional pending navigation cafe"])
    await shell.page.goto(`${shell.productionUrl}/#review`)
    await shell.page.getByRole("button", { name: "Run local categorization" }).click()
    await expect(shell.page.getByRole("heading", { name: "Fictional pending navigation cafe" })).toBeVisible({ timeout: 15_000 })

    let requestReached!: () => void
    let release!: () => void
    const reached = new Promise<void>((resolve) => { requestReached = resolve })
    const hold = new Promise<void>((resolve) => { release = resolve })
    let approvals = 0
    await shell.page.route("**/api/categorization/approve", async (route) => {
      approvals += 1
      requestReached()
      await hold
      const response = await route.fetch()
      await route.fulfill({ response })
    })
    await shell.page.getByRole("button", { name: "Confirm this group" }).last().click()
    await reached
    await shell.page.goto(`${shell.productionUrl}/#transactions`)
    await shell.page.goto(`${shell.productionUrl}/#review`)
    await expect(shell.page.getByRole("button", { name: "Confirm this group" }).last()).toBeDisabled()
    expect(approvals).toBe(1)
    release()
    await expect.poll(async () => (await readGroups(shell, "ledger", "approved")).total)
      .toBe(1)
    expect(approvals).toBe(1)
    expect((await readGroups(shell, "ledger", "approved")).groups[0].description)
      .toBe("Fictional pending navigation cafe")
  })

  test("a stale cross-tab proposal retains the draft and cannot be retried without explicit rebase", async ({ shell }) => {
    await shell.seedReviewTransactions(["Fictional revision coffee"])
    await shell.page.goto(`${shell.productionUrl}/#review`)
    await shell.page.getByRole("button", { name: "Run local categorization" }).click()
    await expect(shell.page.getByRole("heading", { name: "Fictional revision coffee" })).toBeVisible({ timeout: 15_000 })
    const before = await readGroups(shell, "ledger")
    const oldRevision = before.groups[0].revision as number

    await shell.page.getByRole("combobox", { name: "Category" }).click()
    await shell.page.getByRole("option", { name: "Health" }).click()
    const otherTab = await shell.page.context().newPage()
    await otherTab.goto(`${shell.productionUrl}/#review`)
    const startResponse = otherTab.waitForResponse((response) =>
      response.url().includes("/api/categorization/start") && response.request().method() === "POST")
    await otherTab.getByRole("button", { name: "Run local categorization" }).click()
    await expect(otherTab.getByRole("heading", { name: "Fictional revision coffee" })).toBeVisible({ timeout: 15_000 })
    const startedJob = await (await startResponse).json() as { id: string }
    await expect.poll(async () => {
      const response = await shell.api.get(`${shell.productionUrl}/api/categorization/job?id=${encodeURIComponent(startedJob.id)}`)
      return (await response.json() as { status: string }).status
    }, { timeout: 20_000 }).not.toBe("running")
    const after = await readGroups(shell, "ledger")
    expect(after.groups[0].revision).toBeGreaterThan(oldRevision)
    await otherTab.close()

    const approvalRequest = shell.page.waitForRequest((request) =>
      request.url().includes("/api/categorization/approve") && request.method() === "POST")
    const approvalResponse = shell.page.waitForResponse((response) =>
      response.url().includes("/api/categorization/approve") && response.request().method() === "POST")
    await expect(shell.page.getByRole("button", { name: "Confirm this group" }).last()).toBeEnabled()
    await shell.page.getByRole("button", { name: "Confirm this group" }).last().click()
    const [submittedRequest, response] = await Promise.all([approvalRequest, approvalResponse])
    const body = submittedRequest.postDataJSON() as { selections: { revision: number }[] }
    expect(body.selections[0].revision).toBe(oldRevision)
    expect(response.status()).toBe(409)
    await expect(shell.page.getByText(/Proposal changed elsewhere/)).toBeVisible()

    await shell.page.getByRole("button", { name: "Retry loading" }).click()
    await expect(shell.page.getByRole("button", { name: /Rebase my choices to revision/ })).toBeVisible()
    await shell.page.getByRole("button", { name: "Confirm this group" }).last().click()
    await expect(shell.page.getByText(/explicitly rebase or discard/i)).toBeVisible()
    expect((await readGroups(shell, "ledger")).groups[0].revision).toBe(after.groups[0].revision)

    await shell.page.getByRole("button", { name: /Rebase my choices to revision/ }).click()
    const nextRequest = shell.page.waitForRequest((request) =>
      request.url().includes("/api/categorization/approve") && request.method() === "POST")
    await shell.page.getByRole("button", { name: "Confirm this group" }).last().click()
    const rebasedRequest = await nextRequest
    const rebasedBody = rebasedRequest.postDataJSON() as { selections: { revision: number }[] }
    await expect(shell.page.getByText(/1 directly confirmed/)).toBeVisible()
    expect(rebasedBody.selections[0].revision).toBe(after.groups[0].revision)
    const transaction = (await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json())[0]
    expect(transaction.category).toBe("Health")
  })

  test("confirming a manually resolved unmatched Transfer preserves raw cents and counts its Other expense", async ({ shell }) => {
    await shell.seedReviewTransactions(["Fictional transfer between accounts"])
    await shell.page.goto(`${shell.productionUrl}/#review`)
    await shell.page.getByRole("button", { name: "Run local categorization" }).click()
    await expect(shell.page.getByRole("heading", { name: "Fictional transfer between accounts" })).toBeVisible({ timeout: 15_000 })
    await shell.page.getByRole("combobox", { name: "Transaction type", exact: true }).click()
    await shell.page.getByRole("option", { name: "Transfer", exact: true }).click()
    const category = shell.page.getByRole("combobox", { name: "Category", exact: true })
    await expect(category).toContainText("Other")
    const learning = shell.page.getByRole("checkbox", {
      name: /^Reuse confirmed type and category for matching descriptions/,
    })
    await expect(learning).toBeChecked()
    await learning.uncheck()
    await expect(learning).not.toBeChecked()

    let submitted: { selections: { kind: string; category: string | null }[] } | undefined
    await shell.page.route("**/api/categorization/approve", async (route) => {
      submitted = route.request().postDataJSON() as typeof submitted
      await route.continue()
    })
    await shell.page.getByRole("button", { name: "Confirm this group" }).last().click()
    await expect(shell.page.getByText(/1 directly confirmed/)).toBeVisible()
    expect(submitted?.selections[0]).toMatchObject({ kind: "transfer", category: "Other" })

    const transaction = (await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json())[0]
    expect(transaction).toMatchObject({
      description: "Fictional transfer between accounts",
      kind: "expense",
      transaction_type: "transfer",
      transfer_status: "unpaired",
      category: "Other",
      amount_cents: -425,
    })
    const summary = await shell.api.get(`${shell.productionUrl}/api/summary?month=&all=1`)
    expect((await summary.json()).total_cents).toBe(425)
    expect((await summary.json()).categories).toMatchObject({ Other: 425 })
    expect((await (await shell.api.get(`${shell.productionUrl}/api/transaction-type-rules`)).json()).rules)
      .toEqual([])
  })
})

test.describe("Review sample branch learning across pages", () => {
  test.use({
    sampleDescriptions: [
      "Fictional NorthstarHoldings",
      ...Array.from({ length: 22 }, (_, index) => `Fictional sample catalog ${String(index + 1).padStart(2, "0")}`),
      "Fictional NorthstarHoldings #2",
    ],
  })

  test("sample branch reuse is explicit and applies beyond the visible page without ledger writes", async ({ shell }) => {
    await shell.page.goto(`${shell.productionUrl}/#review`)
    await shell.page.getByRole("combobox", { name: "Review source" }).click()
    await shell.page.getByRole("option", { name: "Prepared samples" }).click()
    await shell.page.getByRole("button", { name: "Run local categorization" }).click()
    await expect(shell.page.getByText("Review groups: 24 ready · 0 need a decision", { exact: true })).toBeVisible({ timeout: 20_000 })

    const firstPage = await readGroups(shell, "samples")
    const anchorOnFirstPage = firstPage.groups.some((group) =>
      group.description === "Fictional NorthstarHoldings")
    if (!anchorOnFirstPage) await shell.page.getByRole("button", { name: "Next" }).click()
    await shell.page.getByRole("button", { name: "Fictional NorthstarHoldings" }).click()
    await expect(shell.page.getByRole("checkbox", { name: "Learn category judgments for this prepared sample hash" })).toBeChecked()
    const branchConsent = shell.page.getByRole("checkbox", { name: /Also reuse for explicit whole-token merchant branches/ })
    await expect(branchConsent).not.toBeChecked()
    await branchConsent.check()
    await shell.page.getByRole("button", { name: "Confirm this group" }).last().click()
    await expect(shell.page.getByText(/1 directly confirmed; 1 matching groups automatically applied/)).toBeVisible()

    const pending = await readGroups(shell, "samples")
    expect(pending.total).toBe(22)
    expect(pending.groups.map((group) => group.description))
      .not.toContain("Fictional NorthstarHoldings #2")
    const transactions = await shell.api.get(`${shell.productionUrl}/api/transactions`)
    expect(await transactions.json()).toEqual([])
    const rules = await shell.api.get(`${shell.productionUrl}/api/categorization/rules?source=samples`)
    expect((await rules.json()).rules[0].match_scope).toBe("branches")
  })
})
