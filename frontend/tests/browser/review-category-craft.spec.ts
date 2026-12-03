import { test, expect } from "./fixtures"

for (const theme of ["light", "dark"] as const) {
  test(`individual category controls have measured contrast, touch targets and keyboard behavior in ${theme}`, async ({ shell }) => {
    const { page } = shell
    const errors: string[] = []
    page.on("pageerror", error => errors.push(error.message))
    await shell.seedReviewTransactions(["Fictional craft purchase", "Fictional craft purchase"])
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" })
    await page.goto(`${shell.productionUrl}/#review`)
    await page.getByRole("button", { name: "Run local categorization", exact: true }).click()
    await expect(page.getByText("View 2 transactions", { exact: true })).toBeVisible({ timeout: 20_000 })
    await page.getByText("View 2 transactions", { exact: true }).click()
    const region = page.getByRole("region", { name: "Transactions in this group", exact: true })
    await expect(region.getByRole("listitem")).toHaveCount(2)
    for (const width of [320, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      const targets = await region.locator('select, button, summary').evaluateAll(elements => elements.map(element => {
        const rect = element.getBoundingClientRect()
        return { height: rect.height, width: rect.width, cursor: getComputedStyle(element).cursor }
      }))
      for (const target of targets) {
        expect(target.height).toBeGreaterThanOrEqual(44)
        expect(target.width).toBeGreaterThanOrEqual(44)
      }
      const evidence = await region.evaluate(root => {
        const canvas = document.createElement("canvas")
        canvas.width = canvas.height = 1
        const context = canvas.getContext("2d", { willReadFrequently: true })!
        const rgba = (color: string) => {
          context.clearRect(0, 0, 1, 1)
          context.fillStyle = color
          context.fillRect(0, 0, 1, 1)
          const data = context.getImageData(0, 0, 1, 1).data
          return [data[0], data[1], data[2], data[3] / 255]
        }
        const blend = (fg: number[], bg: number[]) => fg.slice(0, 3).map((value, index) => value * fg[3] + bg[index] * (1 - fg[3]))
        const background = (element: Element) => {
          const parents: Element[] = []
          for (let current: Element | null = element; current; current = current.parentElement) parents.unshift(current)
          return parents.reduce((bg, parent) => blend(rgba(getComputedStyle(parent).backgroundColor), bg), [255, 255, 255])
        }
        const luminance = (rgb: number[]) => rgb.map(value => {
          const channel = value / 255
          return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4
        }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0)
        const ratio = (first: number[], second: number[]) => {
          const a = luminance(first), b = luminance(second)
          return (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
        }
        const text = Array.from(root.querySelectorAll("*")).filter(element =>
          element.getClientRects().length && !element.closest(':disabled, [aria-disabled="true"]') &&
          Array.from(element.childNodes).some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()),
        ).map(element => {
          const bg = background(element)
          return { tag: element.tagName, ratio: ratio(blend(rgba(getComputedStyle(element).color), bg), bg) }
        })
        const controls = Array.from(root.querySelectorAll("select")).map(element => {
          const bg = background(element), style = getComputedStyle(element)
          return { border: ratio(blend(rgba(style.borderColor), bg), bg), cursor: style.cursor }
        })
        return { text, controls }
      })
      for (const item of evidence.text) expect(item.ratio, `${item.tag} text contrast at ${width}px`).toBeGreaterThanOrEqual(4.5)
      for (const item of evidence.controls) {
        expect(item.border).toBeGreaterThanOrEqual(3)
        expect(item.cursor).toBe("pointer")
      }
    }
    const screenshot = test.info().outputPath(`fictional-purchase-category-${theme}.png`)
    await region.screenshot({ path: screenshot })
    await test.info().attach(`fictional-purchase-category-${theme}`, { path: screenshot, contentType: "image/png" })
    const select = region.getByRole("combobox").first()
    await select.selectOption("Dining")
    await select.focus()
    await select.press("ArrowDown")
    await expect(select).toHaveValue("Home")
    expect(await select.evaluate(element => parseFloat(getComputedStyle(element).outlineWidth))).toBeGreaterThan(0)
    await select.press("Tab")
    const save = region.getByRole("button", { name: "Save category", exact: true }).first()
    await expect(save).toBeFocused()
    await save.press("Enter")
    await expect(page.getByRole("region", { name: "Individual category save", exact: true })).toContainText("Category saved for this transaction only")
    await expect(page.getByText("View 1 transaction", { exact: true })).toBeFocused()
    expect(errors).toEqual([])
  })
}

test("a saved individual category keeps group confirmation locked until a failed queue refresh is retried", async ({ shell }) => {
  const { page } = shell
  await shell.seedReviewTransactions(["Fictional refresh-bound purchase", "Fictional refresh-bound purchase"])
  await page.goto(`${shell.productionUrl}/#review`)
  await page.getByRole("button", { name: "Run local categorization", exact: true }).click()
  await expect(page.getByText("View 2 transactions", { exact: true })).toBeVisible({ timeout: 20_000 })
  await page.getByRole("checkbox", { name: "Select Fictional refresh-bound purchase", exact: true }).check()
  await page.getByText("View 2 transactions", { exact: true }).click()
  const region = page.getByRole("region", { name: "Transactions in this group", exact: true })
  await region.getByRole("combobox").first().selectOption("Shopping")
  let fail = true
  await page.route("**/api/categorization/groups?**", route => fail
    ? route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"Unavailable"}' })
    : route.continue())
  await region.getByRole("button", { name: "Save category", exact: true }).first().click()
  const status = page.getByRole("region", { name: "Individual category save", exact: true })
  await expect(status.getByRole("button", { name: "Reload remaining group", exact: true })).toBeVisible()
  for (const button of await page.getByRole("button", { name: "Confirm this group", exact: true }).all()) await expect(button).toBeDisabled()
  await expect(page.getByText("0/100 selected across pages", { exact: true })).toBeVisible()
  fail = false
  await status.getByRole("button", { name: "Reload remaining group", exact: true }).click()
  await expect(page.getByText("View 1 transaction", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Confirm this group", exact: true }).last()).toBeEnabled()
})

test("a retained group-category draft requires explicit rebase after a purchase leaves the group", async ({ shell }) => {
  const { page } = shell
  await shell.seedReviewTransactions(["Fictional rebase purchase", "Fictional rebase purchase"])
  await page.goto(`${shell.productionUrl}/#review`)
  await page.getByRole("button", { name: "Run local categorization", exact: true }).click()
  await expect(page.getByText("View 2 transactions", { exact: true })).toBeVisible({ timeout: 20_000 })
  await page.getByRole("combobox", { name: "Category", exact: true }).click()
  await page.getByRole("option", { name: "Health", exact: true }).click()
  await page.getByText("View 2 transactions", { exact: true }).click()
  const region = page.getByRole("region", { name: "Transactions in this group", exact: true })
  await region.getByRole("combobox").first().selectOption("Shopping")
  await region.getByRole("button", { name: "Save category", exact: true }).first().click()
  await expect(page.getByText("View 1 transaction", { exact: true })).toBeVisible()
  await expect(page.getByRole("combobox", { name: "Category", exact: true })).toContainText("Health")
  await expect(page.getByRole("button", { name: /^Rebase my choices to revision/ })).toBeVisible()
  await page.getByRole("button", { name: "Confirm this group", exact: true }).last().click()
  await expect(page.getByText("Group membership changed. Review the remaining purchases and explicitly rebase your group choices.", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: /^Rebase my choices to revision/ }).click()
  await page.getByRole("button", { name: "Confirm this group", exact: true }).last().click()
  await expect(page.getByText(/1 directly confirmed/)).toBeVisible()
  const rows = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json() as { category: string }[]
  expect(rows.map(row => row.category).sort()).toEqual(["Health", "Shopping"])
})
