import { test, expect } from "./fixtures"

test("production shell serves safe local assets, aliases and no external requests", async ({ shell }) => {
  const external: string[] = []
  const violations: string[] = []
  shell.page.on("request", (request) => {
    if (!new URL(request.url()).hostname.match(/^(127\.0\.0\.1|localhost)$/)) external.push(request.url())
  })
  shell.page.on("console", (message) => {
    if (message.type() === "error" && message.text().includes("Content Security Policy")) violations.push(message.text())
  })
  const response = await shell.page.goto(shell.productionUrl)
  expect(response?.status()).toBe(200)
  const csp = response?.headers()["content-security-policy"] ?? ""
  expect(csp).toContain("script-src 'self'")
  expect(csp).toContain("style-src 'self'")
  expect(csp).toContain("style-src-attr 'unsafe-inline'")
  expect(csp).not.toContain("unsafe-eval")
  expect(csp).not.toContain("script-src 'self' 'unsafe-inline'")
  await expect(shell.page.getByRole("heading", { name: /overview/i })).toBeVisible()
  for (const [hash, title] of [
    ["#categorization", "Review"],
    ["#transaction-review", "Transactions"],
    ["#merchant-review", "Merchant identity evaluation"],
  ] as const) {
    await shell.page.goto(`${shell.productionUrl}/${hash}`)
    await expect(shell.page.getByRole("heading", { name: title, exact: true })).toBeVisible()
  }
  expect(external).toEqual([])
  expect(violations).toEqual([])
  const js = await shell.api.get(`${shell.productionUrl}${await shell.page.locator("script[type=module]").getAttribute("src")}`)
  expect(js.headers()["content-type"]).toMatch(/javascript/)
  expect(js.headers()["x-content-type-options"]).toBe("nosniff")
  const cssHref = await shell.page.locator('link[rel="stylesheet"]').getAttribute("href")
  expect(cssHref).toBeTruthy()
  const css = await shell.api.get(`${shell.productionUrl}${cssHref}`)
  expect(css.headers()["content-type"]).toMatch(/text\/css/)
  for (const path of [
    "/api/not-a-route", "/../README.md", "/%2e%2e/README.md",
    "/assets/%2e%2e/index.html", "/assets/../../money/server.py",
    "/.git/config", "/assets/nonexistent.js.map",
  ]) {
    const result = await shell.api.get(`${shell.productionUrl}${path}`)
    expect(result.status(), path).toBe(404)
    if (path.startsWith("/api/")) expect(result.headers()["content-type"]).toContain("application/json")
  }
})

test("opt-in Python release serves a real persisted fictional API workflow", async ({ shell }) => {
  await shell.seedTransaction()
  const response = await shell.api.get(`${shell.productionUrl}/api/transactions`)
  expect(response.status()).toBe(200)
  const transactions = await response.json() as Array<{ description: string }>
  expect(transactions.map((row) => row.description)).toContain("Fictional coffee")
})

test("Vite proxy forwards valid same-origin requests and rejects hostile proxy inputs", async ({ shell }) => {
  await shell.startDevelopment()
  const apiPath = `${shell.developmentUrl}/api/transactions`
  const before = await shell.api.get(apiPath, { headers: { Origin: shell.developmentUrl } })
  expect(before.status()).toBe(200)
  await shell.seedTransaction()
  const validWrite = await shell.api.post(`${shell.developmentUrl}/api/merchants`, {
    headers: { Origin: shell.developmentUrl, "Content-Type": "application/json" },
    data: { name: "Fictional proxy merchant" },
  })
  expect(validWrite.status()).toBe(200)
  const badHost = await shell.api.get(apiPath, {
    headers: { Host: "attacker.test", Origin: shell.developmentUrl },
  })
  expect(badHost.status()).toBe(403)
  const badOrigin = await shell.api.post(`${shell.developmentUrl}/api/merchants`, {
    headers: { Origin: "http://attacker.test", "Content-Type": "application/json" },
    data: { name: "Must not be forwarded" },
  })
  expect(badOrigin.status()).toBe(403)
  const crossSite = await shell.api.get(apiPath, {
    headers: { Origin: shell.developmentUrl, "Sec-Fetch-Site": "cross-site" },
  })
  expect(crossSite.status()).toBe(403)
  const unsupported = await shell.api.fetch(`${shell.developmentUrl}/api/transactions`, {
    method: "PUT", headers: { Origin: shell.developmentUrl },
  })
  expect(unsupported.status()).toBe(403)
  const missing = await shell.api.get(`${shell.developmentUrl}/api/not-a-route`, {
    headers: { Origin: shell.developmentUrl },
  })
  expect(missing.status()).toBe(404)
  expect(missing.headers()["content-type"]).toContain("application/json")
  const merchants = await shell.api.get(`${shell.productionUrl}/api/user-merchants`)
  expect((await merchants.json()).map((merchant: { name: string }) => merchant.name))
    .toContain("Fictional proxy merchant")
  expect((await shell.api.get(`${shell.productionUrl}/api/transactions`)).status()).toBe(200)
})

test("Vite dev shell has no implicit API target", async ({ shell }) => {
  await shell.startDevelopment(null)
  const response = await shell.api.get(`${shell.developmentUrl}/api/transactions`, {
    headers: { Origin: shell.developmentUrl },
  })
  expect(response.status()).toBe(503)
  expect(await response.json()).toEqual({
    error: "Set MONEY_API_ORIGIN to an explicit loopback Python server origin.",
  })
})

test("static preview explains its missing backend instead of returning HTML as API data", async ({ shell }) => {
  const previewUrl = await shell.startStaticPreview()
  for (const method of ["GET", "POST"]) {
    const response = await shell.api.fetch(`${previewUrl}/api/categorization/info`, {
      method,
      headers: { Origin: previewUrl, "Content-Type": "application/json" },
      ...(method === "POST" ? { data: {} } : {}),
    })
    expect(response.status()).toBe(503)
    expect(response.headers()["content-type"]).toContain("application/json")
    expect((await response.json()).code).toBe("STATIC_PREVIEW")
  }
  await shell.page.goto(`${previewUrl}/#review`)
  await expect(shell.page.getByRole("alert")).toContainText("Static preview has no backend connected.")
  await expect(shell.page.getByText("The local service returned invalid data.", { exact: true })).toHaveCount(0)
})
