import type { Page } from "@playwright/test"
import { test, expect } from "./fixtures"
import { operationId, postJson, saveBudget, seedPlanningRows } from "./planning-helpers"

async function noOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({
    viewport: innerWidth, root: document.documentElement.scrollWidth, body: document.body.scrollWidth,
  }))
  expect(dimensions.root).toBeLessThanOrEqual(dimensions.viewport + 1)
  expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport + 1)
}

async function usableControls(page: Page) {
  const controls = await page.getByRole("main").locator("button, input, select, summary, a[href]").evaluateAll(elements =>
    elements.filter(element => element.getClientRects().length > 0).map(element => {
      const target = element instanceof HTMLInputElement && ["checkbox", "radio"].includes(element.type)
        ? element.labels?.[0] ?? element : element
      const bounds = target.getBoundingClientRect()
      const scale = Number(getComputedStyle(document.documentElement).zoom) || 1
      return {
        name: element.getAttribute("aria-label") || element.textContent?.trim() || element.id,
        height: bounds.height / scale, width: bounds.width / scale,
        cursor: getComputedStyle(element).cursor, disabled: element.matches(":disabled"),
        input: element instanceof HTMLInputElement,
      }
    }))
  for (const control of controls) {
    expect.soft(control.height, `${control.name}: target height`).toBeGreaterThanOrEqual(43.5)
    expect.soft(control.width, `${control.name}: target width`).toBeGreaterThanOrEqual(43.5)
    if (!control.disabled && !control.input) expect.soft(control.cursor, `${control.name}: pointer`).toBe("pointer")
  }
}

async function textContrast(page: Page) {
  const results = await page.getByRole("main").evaluate(main => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 1
    const context = canvas.getContext("2d")
    if (!context) throw new Error("Contrast measurement canvas unavailable")
    const rgba = (color: string) => {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = color
      context.fillRect(0, 0, 1, 1)
      return [...context.getImageData(0, 0, 1, 1).data].map((channel, index) => index === 3 ? channel / 255 : channel)
    }
    const over = (front: number[], back: number[]) =>
      front.slice(0, 3).map((channel, index) => channel * front[3] + back[index] * (1 - front[3])).concat(1)
    const luminance = (color: number[]) => color.slice(0, 3).map(channel => {
      const value = channel / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0)
    return [...main.querySelectorAll("p, h1, h2, label, button, input, select, summary, th, td, a[href]")]
      .filter(element => element.getClientRects().length > 0 && !element.matches(":disabled") &&
        getComputedStyle(element).visibility !== "hidden" &&
        (element.textContent?.trim() || element instanceof HTMLInputElement && element.value))
      .map(element => {
        const layers: number[][] = []
        for (let parent: Element | null = element; parent; parent = parent.parentElement) {
          layers.unshift(rgba(getComputedStyle(parent).backgroundColor))
        }
        const background = layers.reduce((back, front) => over(front, back), [255, 255, 255, 1])
        const style = getComputedStyle(element)
        const foreground = over(rgba(style.color), background)
        const light = Math.max(luminance(foreground), luminance(background))
        const dark = Math.min(luminance(foreground), luminance(background))
        const large = parseFloat(style.fontSize) >= 24 ||
          parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700
        return {
          text: (element.textContent?.trim() || element.id).slice(0, 100),
          ratio: (light + 0.05) / (dark + 0.05), minimum: large ? 3 : 4.5,
        }
      })
  })
  expect(results.length).toBeGreaterThan(0)
  for (const result of results) {
    expect.soft(result.ratio, `${result.text}: measured text contrast`).toBeGreaterThanOrEqual(result.minimum)
  }
  return results
}

for (const colorScheme of ["light", "dark"] as const) {
  for (const layout of [
    { width: 320, zoom: 1 }, { width: 768, zoom: 1 },
    { width: 1440, zoom: 1 }, { width: 768, zoom: 2 },
  ]) {
    test(`new planning surfaces at ${layout.width}px, CSS zoom ${layout.zoom}, ${colorScheme}`, async ({ shell }, info) => {
      test.setTimeout(90_000)
      const errors: string[] = []
      shell.page.on("pageerror", error => errors.push(error.message))
      await seedPlanningRows(shell, [
        { date: "2026-10-01", description: "Fictional prior cafe", amount: "-1.23", category: "Dining" },
        { date: "2026-11-01", description: `Fictional 架空 café ${"長い混在évidence".repeat(14)}`, amount: "-2.34", category: "Dining" },
        { date: "2026-11-02", description: "Fictional refund", amount: "0.34", kind: "expense", category: "Dining" },
      ])
      await saveBudget(shell, "2027-01", 0, { Dining: 0, Groceries: 60001 }, 650000)
      const obligationName = `Fictional monthly service ${"架空é".repeat(12)}`
      await postJson(shell, "/api/recurring", {
        id: null, expected_revision: 0, operation_id: operationId(), name: obligationName,
        section: "bill", cadence: "monthly", amount_cents: 123, anchor_date: "2026-01-31",
        category: "Utilities", status: "active", transaction_ids: [],
      })
      const backup = await postJson<{ download_token: string }>(shell, "/api/backups", {})
      const download = await shell.api.get(`${shell.productionUrl}/api/backups/download?token=${backup.download_token}`)
      expect(download.ok()).toBe(true)
      const packageBytes = await download.body()
      await shell.page.setViewportSize({ width: layout.width, height: 1000 })
      await shell.page.emulateMedia({ colorScheme, reducedMotion: "reduce" })
      for (const route of ["overview", "budgets", "recurring", "backup"] as const) {
        await shell.page.goto(`${shell.productionUrl}/#${route}`)
        await shell.page.evaluate(zoom => { document.documentElement.style.zoom = String(zoom) }, layout.zoom)
        if (route === "overview") {
          await shell.page.getByLabel("Month", { exact: true }).fill("2026-11")
          await expect(shell.page.getByTestId("overview-total")).toHaveText("$2.00")
          await shell.page.getByText("Monthly amounts and coverage", { exact: true }).click()
          await expect(shell.page.getByRole("region", { name: "Monthly spending data", exact: true }).getByRole("row")).toHaveCount(13)
        } else if (route === "budgets") {
          await shell.page.getByLabel("Budget month", { exact: true }).fill("2027-01")
          await expect(shell.page.getByLabel("Dining (CAD, optional)", { exact: true })).toHaveValue("0.00")
          await expect(shell.page.getByLabel("Groceries (CAD, optional)", { exact: true })).toHaveValue("600.01")
          await shell.page.getByLabel("Dining (CAD, optional)", { exact: true }).focus()
          await shell.page.keyboard.press("Tab")
          await expect(shell.page.getByLabel("Home (CAD, optional)", { exact: true })).toBeFocused()
          expect(await shell.page.getByLabel("Home (CAD, optional)", { exact: true }).evaluate(element => {
            const style = getComputedStyle(element)
            return style.outlineStyle !== "none" || style.boxShadow !== "none"
          })).toBe(true)
        } else if (route === "recurring") {
          await shell.page.getByLabel("Forecast month", { exact: true }).fill("2026-11")
          await shell.page.getByRole("button", { name: obligationName, exact: true }).click()
          await expect(shell.page.getByLabel("Name", { exact: true })).toHaveValue(obligationName)
          await expect(shell.page.getByLabel("Calendar anchor", { exact: true })).toHaveValue("2026-01-31")
        } else {
          await shell.page.getByLabel("Local backup package", { exact: true }).setInputFiles({
            name: "fictional-craft.money-backup", mimeType: "application/octet-stream", buffer: packageBytes,
          })
          await expect(shell.page.getByRole("heading", { name: "Validated restore preview", exact: true })).toBeVisible()
          await expect(shell.page.getByRole("button", { name: "Replace workspace with this backup", exact: true })).toBeDisabled()
        }
        await expect(shell.page.getByRole("main")).toHaveCount(1)
        await expect(shell.page.getByRole("heading", { level: 1 })).toHaveCount(1)
        const name = `${route}-${colorScheme}-${layout.width}-zoom-${layout.zoom}`
        const path = info.outputPath(`${name}.png`)
        await shell.page.screenshot({ path, fullPage: true, animations: "disabled" })
        await info.attach(name, { path, contentType: "image/png" })
        await noOverflow(shell.page)
        await usableControls(shell.page)
        await info.attach(`${name}-text-contrast`, {
          body: JSON.stringify(await textContrast(shell.page), null, 2), contentType: "application/json",
        })
      }
      expect(errors).toEqual([])
    })
  }
}
