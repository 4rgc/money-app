import type { APIRequestContext } from "@playwright/test"
import { test, expect } from "./fixtures"

type SeedRow = {
  date: string
  description: string
  amount: string
  kind?: string
  category?: string
  irregular?: boolean
}
type Workspace = { api: APIRequestContext; productionUrl: string }

// Only fictional statements; all persisted setup uses the existing HTTP API.
async function seed(shell: Workspace, rows: SeedRow[], selected = rows.map((_, index) => index), account = "Fictional overview checking") {
  const post = async (path: string, data: unknown) => {
    const response = await shell.api.post(`${shell.productionUrl}${path}`, {
      headers: { Origin: shell.productionUrl, "Content-Type": "application/json" },
      data,
    })
    expect(response.ok()).toBeTruthy()
    return response.json()
  }
  const preview = await post("/api/preview", {
    account,
    source: ["Date,Description,Amount", ...rows.map((row) => `${row.date},${row.description},${row.amount}`)].join("\n"),
    mapping: { date: "Date", description: "Description", amount: "Amount", date_format: "%Y-%m-%d", expense_positive: false },
  })
  await post("/api/commit", { token: preview.token, selected })
  const transactions = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()
  for (const index of selected) {
    const row = rows[index]
    if (!row.kind && !row.category && !row.irregular) continue
    const transaction = transactions.find((item: { description: string; account: string }) =>
      item.description === row.description && item.account === account)
    const expected = {
      kind: transaction.kind, category: transaction.category,
      irregular: !!transaction.irregular, group_name: transaction.group_name,
    }
    await post("/api/update", {
      id: transaction.id, expected,
      changes: { ...expected, kind: row.kind ?? expected.kind, category: row.category ?? expected.category, irregular: row.irregular ?? false },
    })
  }
}

test.describe("Overview — actual spending in a fictional persisted workspace", () => {
  test("month/all dates and regular/all aggregate accounts in exact cents and exclude non-expenses", async ({ shell }) => {
    await seed(shell, [
      { date: "2026-01-01", description: "Fictional cent one", amount: "-0.10", category: "Dining" },
      { date: "2026-01-02", description: "Fictional cent two", amount: "-0.20", category: "Dining" },
      { date: "2026-01-03", description: "Fictional irregular", amount: "-1.01", category: "Shopping", irregular: true },
      { date: "2026-02-01", description: "Fictional February", amount: "-2.02", category: "Other" },
      ...["income", "transfer", "investment", "contribution"].map((kind) => ({
        date: "2026-01-04", description: `Fictional ${kind}`, amount: "-20.00", kind,
      })),
    ])
    await seed(shell, [
      { date: "2026-01-05", description: "Fictional second account", amount: "-0.03", category: "Groceries" },
    ], [0], "Fictional overview card")
    await shell.page.goto(`${shell.productionUrl}/#overview`)
    const total = shell.page.getByTestId("overview-total")
    await expect(total).toHaveText("$2.35")
    await shell.page.getByLabel("Month", { exact: true }).fill("2026-01")
    await expect(total).toHaveText("$0.33")
    await expect(shell.page.getByTestId("overview-loaded-scope")).toContainText("2026-01 · Regular only")
    await expect(shell.page.getByRole("definition").filter({ hasText: "$0.30" })).toBeVisible()
    await expect(shell.page.getByRole("definition").filter({ hasText: "$0.03" })).toBeVisible()
    await shell.page.getByRole("button", { name: "All spending", exact: true }).click()
    await expect(total).toHaveText("$1.34")
    await expect(shell.page.getByRole("button", { name: "All spending", exact: true })).toHaveAttribute("aria-pressed", "true")
    await shell.page.getByRole("button", { name: "All dates", exact: true }).click()
    await expect(total).toHaveText("$3.36")
    await expect(shell.page.getByText("Incomplete report", { exact: true })).toHaveCount(0)
  })

  test("unreviewed and uncategorized expenses disclose incomplete totals and a pending shortcut", async ({ shell }) => {
    await seed(shell, [
      { date: "2026-01-01", description: "Fictional uncategorized", amount: "-1.23" },
      { date: "2026-01-02", description: "Fictional unresolved type", amount: "0.00" },
    ])
    await shell.page.goto(`${shell.productionUrl}/#overview`)
    await expect(shell.page.getByTestId("overview-total")).toHaveText("$1.23")
    await expect(shell.page.getByText("Incomplete report", { exact: true })).toBeVisible()
    await expect(shell.page.getByText("2 transactions need review (including uncategorized expenses).")).toBeVisible()
    await expect(shell.page.getByText("1 uncategorized expenses need a category. Expenses matching the spending filter remain in the total under Uncategorized.")).toBeVisible()
    await expect(shell.page.getByRole("link", { name: "Review unreviewed transactions" })).toHaveAttribute("href", "#transaction-review")
  })

  test("an empty omitted-row month is not presented as complete; a different empty month is clean", async ({ shell }) => {
    await seed(shell, [
      { date: "2026-01-01", description: "Fictional retained February", amount: "-1.00", kind: "transfer" },
      { date: "2026-02-01", description: "Fictional skipped February", amount: "-2.00" },
    ], [0])
    await shell.page.goto(`${shell.productionUrl}/#overview`)
    await shell.page.getByLabel("Month", { exact: true }).fill("2026-02")
    await expect(shell.page.getByTestId("overview-loaded-scope")).toContainText("2026-02")
    await expect(shell.page.getByTestId("overview-total")).toHaveText("$0.00")
    await expect(shell.page.getByText("1 source rows were skipped for this period; their amounts are not included.")).toBeVisible()
    await expect(shell.page.getByText(/No expenses in this loaded scope/)).toBeVisible()
    await shell.page.getByLabel("Month", { exact: true }).fill("2026-03")
    await expect(shell.page.getByTestId("overview-loaded-scope")).toContainText("2026-03")
    await expect(shell.page.getByText("Incomplete report", { exact: true })).toHaveCount(0)
  })

  test("pending/failed refreshes keep the loaded scope stale, late responses cannot replace newer filters, and retry uses current filters", async ({ shell }) => {
    await seed(shell, [
      { date: "2026-01-01", description: "Fictional January", amount: "-1.01", category: "Dining" },
      { date: "2026-02-01", description: "Fictional February", amount: "-2.02", category: "Other" },
    ])
    await shell.page.goto(`${shell.productionUrl}/#overview`)
    await expect(shell.page.getByTestId("overview-total")).toHaveText("$3.03")
    let release!: () => void
    let reached!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const started = new Promise<void>((resolve) => { reached = resolve })
    let failFebruary = true
    await shell.page.route("**/api/report?**", async (route) => {
      const month = new URL(route.request().url()).searchParams.get("month")
      if (month === "2026-01") {
        const response = await route.fetch()
        reached()
        await hold
        await route.fulfill({ response })
      } else if (month === "2026-02" && failFebruary) {
        await route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"fictional report failure"}' })
      } else await route.continue()
    })
    await shell.page.getByLabel("Month", { exact: true }).fill("2026-01")
    await started
    await expect(shell.page.getByText("Stale report", { exact: true })).toBeVisible()
    await expect(shell.page.getByTestId("overview-loaded-scope")).toContainText("Last loaded: All dates")
    await expect(shell.page.getByTestId("overview-requested-scope")).toContainText("2026-01")
    await shell.page.getByLabel("Month", { exact: true }).fill("2026-02")
    await expect(shell.page.getByText("Could not refresh the report", { exact: true })).toBeVisible()
    release()
    await expect(shell.page.getByTestId("overview-total")).toHaveText("$3.03")
    await expect(shell.page.getByTestId("overview-loaded-scope")).toContainText("Last loaded: All dates")
    failFebruary = false
    await shell.page.getByRole("button", { name: "Retry current filters" }).click()
    await expect(shell.page.getByTestId("overview-total")).toHaveText("$2.02")
    await expect(shell.page.getByTestId("overview-loaded-scope")).toContainText("Loaded: 2026-02 · Regular only")
    await expect(shell.page.getByText("Stale report", { exact: true })).toHaveCount(0)
  })

  test("unknown legacy coverage remains visible even for empty results; long category names fit OS themes at 320px", async ({ shell }) => {
    const longCategory = "Fictional長い分類".repeat(7)
    await seed(shell, [
      { date: "2026-01-01", description: "Fictional long category", amount: "-0.01", category: longCategory },
    ])
    // Simulate the existing legacy-import coverage field without touching a database.
    await shell.page.route("**/api/report?**", async (route) => {
      const response = await route.fetch()
      const body = await response.json()
      body.summary.unknown_import_count = 1
      await route.fulfill({ response, json: body })
    })
    await shell.page.setViewportSize({ width: 320, height: 800 })
    await shell.page.goto(`${shell.productionUrl}/#overview`)
    await expect(shell.page.getByText(longCategory, { exact: true })).toBeVisible()
    for (const colorScheme of ["light", "dark"] as const) {
      await shell.page.emulateMedia({ colorScheme, reducedMotion: "reduce" })
      expect(await shell.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
    }
    await shell.page.getByLabel("Month", { exact: true }).fill("2026-02")
    await expect(shell.page.getByTestId("overview-loaded-scope")).toContainText("2026-02")
    await expect(shell.page.getByTestId("overview-total")).toHaveText("$0.00")
    await expect(shell.page.getByText("Coverage is unknown for 1 older imports.")).toBeVisible()
    await shell.page.getByRole("button", { name: "All dates", exact: true }).focus()
    await shell.page.keyboard.press("Enter")
    await expect(shell.page.getByTestId("overview-total")).toHaveText("$0.01")
  })
})
