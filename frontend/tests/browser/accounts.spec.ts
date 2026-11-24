import { expect, test } from "./fixtures"
import {
  beginAccount, createAccount, deferred, loadAccountPreview, openImports,
  savedAccounts, seedAccount, uploadStatement,
} from "./account-helpers"

test("existing account identity reaches preview and final check without another creation", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  const first = await seedAccount(api, productionUrl, "Fictional existing checking")
  const second = await seedAccount(api, productionUrl, "Fictional existing savings")
  let creations = 0
  page.on("request", request => { if (request.method() === "POST" && new URL(request.url()).pathname === "/api/accounts") creations++ })
  await openImports(page, productionUrl)
  await page.getByLabel("Account", { exact: true }).selectOption(String(second.id))
  const requested = page.waitForRequest("**/api/preview")
  await loadAccountPreview(page)
  const payload = (await requested).postDataJSON() as { account_id: number; account?: string }
  expect(payload.account_id).toBe(second.id)
  expect(payload.account).toBeUndefined()
  await expect(page.locator("p").filter({ hasText: second.name })).toBeVisible()
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Final check", exact: true })).toBeVisible()
  await expect(page.locator("p").filter({ hasText: second.name })).toBeVisible()
  await page.getByRole("button", { name: "Import selected rows", exact: true }).click()
  await expect(page.getByRole("status").filter({ hasText: "1 transactions imported" })).toBeVisible()
  const rows = await (await api.get(`${productionUrl}/api/transactions`)).json() as { account: string }[]
  expect(rows.map(row => row.account)).toEqual([second.name])
  expect(await savedAccounts(api, productionUrl)).toEqual(expect.arrayContaining([first, second]))
  expect(creations).toBe(0)
})

test("empty account creation persists immediately after canceled import and isolated backend restart", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  await openImports(page, productionUrl)
  await expect(page.getByText(/No accounts/)).toBeVisible()
  await createAccount(page, "Fictional empty account")
  const accounts = await savedAccounts(api, productionUrl)
  expect(accounts).toHaveLength(1)
  expect(await (await api.get(`${productionUrl}/api/transactions`)).json()).toEqual([])
  await page.getByRole("link", { name: "Overview", exact: true }).click()
  await shell.restartBackend()
  await openImports(page, productionUrl)
  await page.reload()
  await page.getByLabel("Account", { exact: true }).selectOption(String(accounts[0].id))
  expect(await savedAccounts(api, productionUrl)).toEqual(accounts)
  expect(await (await api.get(`${productionUrl}/api/transactions`)).json()).toEqual([])
  await loadAccountPreview(page)
  await expect(page.locator("p").filter({ hasText: "Fictional empty account" })).toBeVisible()
})

test("concurrent tabs creating an exact duplicate offer the existing identity without selecting it", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  const other = await page.context().newPage()
  await Promise.all([openImports(page, productionUrl), openImports(other, productionUrl)])
  await Promise.all([beginAccount(page, "Fictional concurrent"), beginAccount(other, "Fictional concurrent")])
  const responses = [page, other].map(tab => tab.waitForResponse(response =>
    response.request().method() === "POST" && new URL(response.url()).pathname === "/api/accounts"))
  await Promise.all([page, other].map(tab => tab.getByRole("button", { name: "Create account", exact: true }).click()))
  const bodies = await Promise.all(responses.map(async response => (await (await response).json()) as { status: string }))
  expect(bodies.map(body => body.status).sort()).toEqual(["created", "exists"])
  const losingTab = [page, other][bodies.findIndex(body => body.status === "exists")]
  const accounts = await savedAccounts(api, productionUrl)
  expect(accounts).toHaveLength(1)
  await expect(losingTab.getByLabel("Account", { exact: true })).not.toHaveValue(String(accounts[0].id))
  await losingTab.getByRole("button", { name: "Select existing account", exact: true }).click()
  await expect(losingTab.getByLabel("Account", { exact: true })).toHaveValue(String(accounts[0].id))
  expect(await (await api.get(`${productionUrl}/api/transactions`)).json()).toEqual([])
})

test("failed account listing is not empty and retry retains the chosen statement", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  const account = await seedAccount(api, productionUrl, "Fictional list retry")
  let fail = true
  await page.route("**/api/accounts", route => route.request().method() === "GET" && fail
    ? route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"Fictional unavailable"}' })
    : route.continue())
  await openImports(page, productionUrl)
  await expect(page.getByRole("button", { name: "Retry loading accounts", exact: true })).toBeVisible()
  await expect(page.getByText(/No accounts/)).toHaveCount(0)
  await uploadStatement(page)
  await expect(page.getByText("Current file: fictional-account.csv", { exact: true })).toBeVisible()
  fail = false
  await page.getByRole("button", { name: "Retry loading accounts", exact: true }).click()
  await page.getByLabel("Account", { exact: true }).selectOption(String(account.id))
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Mapping", exact: true })).toBeVisible()
  await page.getByLabel("Institution identifier (optional)").fill("Fictional retained mapping")
  await page.getByRole("button", { name: "Back", exact: true }).click()
  await beginAccount(page, "Fictional another account")
  await page.getByRole("button", { name: "Create account", exact: true }).click()
  await expect(page.getByLabel("Account", { exact: true }).locator("option:checked")).toHaveText("Fictional another account")
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByLabel("Institution identifier (optional)")).toHaveValue("Fictional retained mapping")
})

for (const delayed of [false, true]) {
  test(`${delayed ? "inflight" : "loaded"} preview cannot survive selection of a different saved account`, async ({ shell }) => {
    const { page, api, productionUrl } = shell
    const first = await seedAccount(api, productionUrl, "Fictional old destination")
    const second = await seedAccount(api, productionUrl, "Fictional new destination")
    await openImports(page, productionUrl)
    await page.getByLabel("Account", { exact: true }).selectOption(String(first.id))
    const arrived = deferred(), release = deferred(), finished = deferred()
    if (delayed) await page.route("**/api/preview", async route => {
      const response = await route.fetch()
      arrived.resolve()
      await release.promise
      await route.fulfill({ response })
      finished.resolve()
    })
    await uploadStatement(page)
    await page.getByRole("button", { name: "Continue", exact: true }).click()
    await page.getByRole("button", { name: "Continue", exact: true }).click()
    if (delayed) await arrived.promise
    else {
      await expect(page.getByRole("heading", { name: "Preview", exact: true })).toBeVisible()
      await page.getByRole("button", { name: "Back", exact: true }).click()
    }
    await page.getByRole("button", { name: "Back", exact: true }).click()
    await page.getByLabel("Account", { exact: true }).selectOption(String(second.id))
    if (delayed) {
      release.resolve()
      await finished.promise
      await page.unroute("**/api/preview")
    }
    await expect(page.getByRole("heading", { name: "File and account", exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Import selected rows", exact: true })).toHaveCount(0)
    const requested = page.waitForRequest("**/api/preview")
    await page.getByRole("button", { name: "Continue", exact: true }).click()
    await page.getByRole("button", { name: "Continue", exact: true }).click()
    expect((await requested).postDataJSON()).toMatchObject({ account_id: second.id })
    await expect(page.locator("p").filter({ hasText: "Fictional new destination" })).toBeVisible()
  })
}

test("a late creation acknowledgment cannot replace a newer saved destination", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  const newer = await seedAccount(api, productionUrl, "Fictional newer choice")
  await openImports(page, productionUrl)
  const arrived = deferred(), release = deferred(), finished = deferred()
  await page.route("**/api/accounts", async route => {
    if (route.request().method() !== "POST") return route.continue()
    const response = await route.fetch()
    arrived.resolve()
    await release.promise
    await route.fulfill({ response })
    finished.resolve()
  })
  await beginAccount(page, "Fictional delayed creation")
  await page.getByRole("button", { name: "Create account", exact: true }).click()
  await arrived.promise
  await page.getByLabel("Account", { exact: true }).selectOption(String(newer.id))
  release.resolve()
  await finished.promise
  await expect(page.getByLabel("Account", { exact: true })).toHaveValue(String(newer.id))
  expect((await savedAccounts(api, productionUrl)).map(account => account.name)).toEqual(
    expect.arrayContaining(["Fictional delayed creation", newer.name]),
  )
})

test("lost creation reply is reconciled by its exact receipt across route changes without replay", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  let posts = 0
  let operation = ""
  await page.route("**/api/accounts", async route => {
    if (route.request().method() !== "POST") return route.continue()
    posts++
    operation = (route.request().postDataJSON() as { operation_id: string }).operation_id
    await route.fetch()
    await route.abort("failed")
  })
  await openImports(page, productionUrl)
  await beginAccount(page, "Fictional saved lost reply")
  await page.getByRole("button", { name: "Create account", exact: true }).evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
  await expect(page.getByRole("button", { name: "Check saved account creation", exact: true })).toBeEnabled()
  expect(operation).toMatch(/^[0-9a-f]{32}$/)
  await page.getByRole("link", { name: "Transactions", exact: true }).click()
  await page.getByRole("link", { name: "Imports", exact: true }).click()
  await expect(page.getByText("Submitted name: Fictional saved lost reply", { exact: true })).toBeVisible()
  const recovered = page.waitForRequest("**/api/accounts/creation?**")
  await page.getByRole("button", { name: "Check saved account creation", exact: true }).click()
  expect(new URL((await recovered).url()).searchParams.get("operation_id")).toBe(operation)
  const accounts = await savedAccounts(api, productionUrl)
  await expect(page.getByLabel("Account", { exact: true })).toHaveValue(String(accounts[0].id))
  await expect(page.getByRole("button", { name: "Check saved account creation", exact: true })).toHaveCount(0)
  expect(posts).toBe(1)
  expect(await (await api.get(`${productionUrl}/api/transactions`)).json()).toEqual([])
  expect(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }))).toEqual({ local: {}, session: {} })
})

test("failed reconciliation stays locked; confirmed absence permits an explicit new attempt only", async ({ shell }) => {
  const { page, productionUrl } = shell
  const operations: string[] = []
  let failRead = true
  await page.route("**/api/accounts", async route => {
    if (route.request().method() !== "POST") return route.continue()
    operations.push((route.request().postDataJSON() as { operation_id: string }).operation_id)
    if (operations.length === 1) await route.abort("failed")
    else await route.continue()
  })
  await page.route("**/api/accounts/creation?**", route => failRead
    ? route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"Fictional read unavailable"}' })
    : route.continue())
  await openImports(page, productionUrl)
  await beginAccount(page, "Fictional absent creation")
  await page.getByRole("button", { name: "Create account", exact: true }).click()
  await page.getByRole("button", { name: "Check saved account creation", exact: true }).click()
  await expect(page.getByRole("button", { name: "Check saved account creation", exact: true })).toBeEnabled()
  await expect(page.getByRole("button", { name: "Retry account creation", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Create account", exact: true })).toBeDisabled()
  expect(operations).toHaveLength(1)
  failRead = false
  await page.getByRole("button", { name: "Check saved account creation", exact: true }).click()
  await expect(page.getByRole("button", { name: "Retry account creation", exact: true })).toBeEnabled()
  expect(operations).toHaveLength(1)
  await page.getByRole("button", { name: "Retry account creation", exact: true }).click()
  await expect(page.getByLabel("Account", { exact: true }).locator("option:checked")).toHaveText("Fictional absent creation")
  expect(operations).toHaveLength(2)
  expect(operations[1]).toBe(operations[0])
})

test("an equal name created elsewhere cannot acknowledge this tab's absent operation", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  let operation = ""
  let posts = 0
  await page.route("**/api/accounts", async route => {
    if (route.request().method() !== "POST") return route.continue()
    posts++
    operation = (route.request().postDataJSON() as { operation_id: string }).operation_id
    if (posts === 1) await route.abort("failed")
    else await route.continue()
  })
  await openImports(page, productionUrl)
  await beginAccount(page, "Fictional equal name")
  await page.getByRole("button", { name: "Create account", exact: true }).click()
  await expect(page.getByRole("button", { name: "Check saved account creation", exact: true })).toBeEnabled()
  const elsewhere = await seedAccount(api, productionUrl, "Fictional equal name")
  const receipt = await (await api.get(`${productionUrl}/api/accounts/creation?operation_id=${operation}`)).json()
  expect(receipt).toEqual({ operation_id: operation, account: null })
  await page.getByRole("button", { name: "Check saved account creation", exact: true }).click()
  await expect(page.getByLabel("Account", { exact: true })).not.toHaveValue(String(elsewhere.id))
  await expect(page.getByRole("button", { name: "Retry account creation", exact: true })).toBeEnabled()
  expect(posts).toBe(1)
  await page.getByRole("button", { name: "Retry account creation", exact: true }).click()
  await expect(page.getByLabel("Account", { exact: true })).not.toHaveValue(String(elsewhere.id))
  await page.getByRole("button", { name: "Select existing account", exact: true }).click()
  await expect(page.getByLabel("Account", { exact: true })).toHaveValue(String(elsewhere.id))
  expect(posts).toBe(2)
})

test("a wrong operation marker with an equal name leaves creation unresolved", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  await page.route("**/api/accounts", route => route.request().method() === "POST" ? route.abort("failed") : route.continue())
  await openImports(page, productionUrl)
  await beginAccount(page, "Fictional wrong receipt")
  await page.getByRole("button", { name: "Create account", exact: true }).click()
  await expect(page.getByRole("button", { name: "Check saved account creation", exact: true })).toBeEnabled()
  const elsewhere = await seedAccount(api, productionUrl, "Fictional wrong receipt")
  await page.route("**/api/accounts/creation?**", route => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ operation_id: "f".repeat(32), account: elsewhere }),
  }))
  await page.getByRole("button", { name: "Check saved account creation", exact: true }).click()
  await expect(page.getByRole("button", { name: "Check saved account creation", exact: true })).toBeEnabled()
  await expect(page.getByLabel("Account", { exact: true })).not.toHaveValue(String(elsewhere.id))
  await expect(page.getByRole("button", { name: "Retry account creation", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Create account", exact: true })).toBeDisabled()
})

test("account list loading is visible rather than reported as an empty workspace", async ({ shell }) => {
  const { page, productionUrl } = shell
  const arrived = deferred(), release = deferred()
  await page.route("**/api/accounts", async route => {
    if (route.request().method() !== "GET") return route.continue()
    arrived.resolve()
    await release.promise
    await route.continue()
  })
  await openImports(page, productionUrl)
  await arrived.promise
  await expect(page.getByText(/Loading accounts/)).toBeVisible()
  await expect(page.getByText(/No accounts/)).toHaveCount(0)
  release.resolve()
  await expect(page.getByText(/No accounts/)).toBeVisible()
})
