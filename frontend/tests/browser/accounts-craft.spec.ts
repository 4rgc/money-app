import type { Locator, Page } from "@playwright/test"
import { expect, test } from "./fixtures"
import { beginAccount, deferred, openImports, savedAccounts, seedAccount } from "./account-helpers"

async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible()
  for (let index = 0; index < 60; index++) {
    await page.keyboard.press("Tab")
    if (await target.evaluate(element => document.activeElement === element)) break
  }
  await expect(target).toBeFocused()
  await target.evaluate(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  })
  expect(await target.evaluate(element => element.matches(":focus-visible")), "keyboard target must paint focus-visible").toBe(true)
  expect(await target.evaluate(element => parseFloat(getComputedStyle(element).outlineWidth))).toBeGreaterThan(0)
}

async function measure(page: Page, context: string) {
  const layout = await page.evaluate(() => ({
    viewport: innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    overflow: Array.from(document.querySelectorAll("main, main *")).filter(element =>
      element.getClientRects().length && element.getBoundingClientRect().right > innerWidth + 1,
    ).slice(0, 10).map(element => ({
      tag: element.tagName, id: element.id, text: element.textContent?.trim().slice(0, 60),
      left: element.getBoundingClientRect().left, right: element.getBoundingClientRect().right,
    })),
  }))
  expect(layout.document, `${context}: layout ${JSON.stringify(layout)}`).toBeLessThanOrEqual(layout.viewport + 1)
  const readability = await page.getByRole("main").evaluate(main => {
    const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1
    const contentWidth = (element: Element) => {
      const style = getComputedStyle(element)
      return element.getBoundingClientRect().width / zoom -
        parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    }
    return {
      zoom,
      effectiveViewport: innerWidth / zoom,
      minimumWidth: Math.min(280, innerWidth / zoom - 96),
      areas: [
        { name: "main content", width: contentWidth(main) },
        ...Array.from(main.querySelectorAll(
          '[aria-labelledby="import-stage"], [aria-label="Account creation"], #import-account, #new-account-name',
        )).filter(element => element.getClientRects().length).map(element => ({
          name: element.id || element.getAttribute("aria-label") || "import stage",
          width: contentWidth(element),
        })),
      ],
    }
  })
  for (const area of readability.areas) {
    expect(area.width, `${context}: readable ${area.name} ${JSON.stringify(readability)}`)
      .toBeGreaterThanOrEqual(readability.minimumWidth)
  }
  const evidence = await page.getByRole("main").evaluate(root => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 1
    const painter = canvas.getContext("2d", { willReadFrequently: true })!
    const rgba = (color: string) => {
      painter.clearRect(0, 0, 1, 1)
      painter.fillStyle = color
      painter.fillRect(0, 0, 1, 1)
      const data = painter.getImageData(0, 0, 1, 1).data
      return [data[0], data[1], data[2], data[3] / 255]
    }
    const blend = (fg: number[], bg: number[]) =>
      fg.slice(0, 3).map((channel, index) => channel * fg[3] + bg[index] * (1 - fg[3]))
    const background = (element: Element) => {
      const chain: Element[] = []
      for (let current: Element | null = element; current; current = current.parentElement) chain.unshift(current)
      return chain.reduce((bg, parent) => blend(rgba(getComputedStyle(parent).backgroundColor), bg), [255, 255, 255])
    }
    const luminance = (rgb: number[]) => rgb.map(value => {
      const c = value / 255
      return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4
    }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0)
    const ratio = (first: number[], second: number[]) => {
      const a = luminance(first), b = luminance(second)
      return (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
    }
    const visible = (element: Element) => element.getClientRects().length > 0
    const enabled = (element: Element) => !element.closest(':disabled, [aria-disabled="true"]')
    const text = Array.from(root.querySelectorAll("*")).filter(element =>
      visible(element) && enabled(element) &&
      (element.matches("input, select") || Array.from(element.childNodes).some(node =>
        node.nodeType === Node.TEXT_NODE && node.textContent?.trim())),
    ).map(element => {
      const bg = background(element), style = getComputedStyle(element)
      return { tag: element.tagName, ratio: ratio(blend(rgba(style.color), bg), bg) }
    })
    const accountActions = new Set([
      "Create new account", "Create account", "Select existing account",
      "Retry loading accounts", "Check saved account creation", "Retry account creation",
    ])
    const controls = Array.from(root.querySelectorAll("select, input, button")).filter(element =>
      visible(element) && (element.matches("#import-account, #new-account-name") ||
        (element.tagName === "BUTTON" && accountActions.has(element.textContent?.trim() ?? ""))),
    ).map(element => {
      const style = getComputedStyle(element), rect = element.getBoundingClientRect(), bg = background(element)
      const lineTops = new Set<number>()
      if (element.tagName === "BUTTON") {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
          if (!walker.currentNode.textContent?.trim()) continue
          const range = document.createRange()
          range.selectNodeContents(walker.currentNode)
          for (const line of range.getClientRects()) lineTops.add(Math.round(line.top))
        }
      }
      return {
        tag: element.tagName, enabled: enabled(element), cursor: style.cursor,
        name: element.textContent?.trim(), textLines: lineTops.size,
        width: rect.width, height: rect.height,
        boundary: ratio(blend(rgba(style.borderTopColor), bg), bg),
        isField: element.matches("select, input"),
        focused: element === document.activeElement,
        focusVisible: element.matches(":focus-visible"),
        outlineStyle: style.outlineStyle,
        outlineColor: style.outlineColor,
        background: bg,
        outline: ratio(blend(rgba(style.outlineColor), bg), bg),
      }
    })
    return { text, controls }
  })
  expect(evidence.text.length).toBeGreaterThan(0)
  expect(evidence.controls.length, `${context}: new account controls are measured`).toBeGreaterThan(0)
  for (const item of evidence.text) expect(item.ratio, `${context}: ${item.tag} text contrast`).toBeGreaterThanOrEqual(4.5)
  for (const item of evidence.controls) {
    expect(item.height, `${context}: ${item.tag} target height`).toBeGreaterThanOrEqual(44)
    expect(item.width, `${context}: ${item.tag} target width`).toBeGreaterThanOrEqual(44)
    if (item.tag === "BUTTON") {
      expect(item.textLines, `${context}: readable action ${item.name}`).toBeGreaterThan(0)
      expect(item.textLines, `${context}: readable action ${item.name}`).toBeLessThanOrEqual(2)
    }
    if (!item.enabled) continue
    if (item.tag !== "INPUT") expect(item.cursor, `${context}: pointer`).toBe("pointer")
    if (item.isField) expect(item.boundary, `${context}: control boundary contrast`).toBeGreaterThanOrEqual(3)
    if (item.focused) {
      expect(item.focusVisible, `${context}: keyboard focus ${JSON.stringify(item)}`).toBe(true)
      expect(item.outlineStyle, `${context}: painted outline`).not.toBe("none")
      expect(item.outline, `${context}: focus contrast ${JSON.stringify(item)}`).toBeGreaterThanOrEqual(3)
    }
  }
  return { ...evidence, readability }
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`account states reflow, retain 44px targets and measured contrast in ${colorScheme}`, async ({ shell }, info) => {
    const { page, api, productionUrl } = shell
    const errors: string[] = []
    page.on("pageerror", error => errors.push(error.message))
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" })
    let failList = true
    await page.route("**/api/accounts", route => failList && route.request().method() === "GET"
      ? route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"Fictional list unavailable"}' })
      : route.continue())
    await openImports(page, productionUrl)
    await expect(page.getByRole("button", { name: "Retry loading accounts", exact: true })).toBeVisible()
    for (const width of [320, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await measure(page, `${colorScheme} failed list ${width}px`)
    }
    failList = false
    await page.getByRole("button", { name: "Retry loading accounts", exact: true }).click()
    await expect(page.getByText(/No accounts yet/)).toBeVisible()
    await beginAccount(page, `Fictional 空の口座 ${"LongueÉvidence".repeat(5)}`)
    const input = page.getByLabel("New account name", { exact: true })
    for (const width of [320, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await tabTo(page, input)
      await measure(page, `${colorScheme} empty/create ${width}px`)
    }
    const arrived = deferred(), release = deferred()
    await page.route("**/api/accounts", async route => {
      if (route.request().method() !== "POST") return route.fallback()
      await route.fetch()
      arrived.resolve()
      await release.promise
      await route.abort("failed")
    })
    await page.getByRole("button", { name: "Create account", exact: true }).click()
    await arrived.promise
    await measure(page, `${colorScheme} pending`)
    release.resolve()
    const check = page.getByRole("button", { name: "Check saved account creation", exact: true })
    await expect(check).toBeVisible()
    for (const width of [320, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await tabTo(page, check)
      const evidence = await measure(page, `${colorScheme} uncertain ${width}px`)
      await info.attach(`${colorScheme}-${width}-contrast`, {
        body: JSON.stringify(evidence, null, 2), contentType: "application/json",
      })
    }
    await page.setViewportSize({ width: 768, height: 1000 })
    await page.evaluate(() => { document.documentElement.style.zoom = "2" })
    await expect(page.locator("html")).toHaveCSS("zoom", "2")
    await tabTo(page, check)
    await measure(page, `${colorScheme} CSS zoom 200%`)
    const path = info.outputPath(`fictional-accounts-${colorScheme}-css-zoom-200.png`)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path, fullPage: true, animations: "disabled" })
    await info.attach(`fictional-accounts-${colorScheme}-css-zoom-200`, { path, contentType: "image/png" })
    await check.press("Enter")
    await expect(check).toHaveCount(0)
    const accounts = await savedAccounts(api, productionUrl)
    await expect(page.getByLabel("Account", { exact: true })).toHaveValue(String(accounts[0].id))
    await expect(page.getByLabel("Account", { exact: true })).toBeFocused()
    await measure(page, `${colorScheme} saved CSS zoom 200%`)
    const navigation = page.getByRole("button", { name: "Toggle navigation", exact: true })
    await tabTo(page, navigation)
    await navigation.press("Enter")
    const sidebar = page.getByRole("dialog", { name: "Sidebar", exact: true })
    await expect(sidebar).toBeVisible()
    await expect(sidebar.getByRole("link", { name: "Imports", exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(sidebar).toBeHidden()
    await expect(navigation).toBeFocused()
    expect(errors).toEqual([])
  })
}

test("every new account action is reachable and operable through keyboard traversal", async ({ shell }) => {
  const { page, api, productionUrl } = shell
  const existing = await seedAccount(api, productionUrl, "Fictional keyboard existing")
  let failList = true
  let failCreation = false
  await page.route("**/api/accounts", route => {
    if (failList && route.request().method() === "GET") return route.fulfill({
      status: 503, contentType: "application/json", body: '{"error":"Fictional keyboard list failure"}',
    })
    if (failCreation && route.request().method() === "POST") return route.abort("failed")
    return route.continue()
  })
  await openImports(page, productionUrl)
  const retryList = page.getByRole("button", { name: "Retry loading accounts", exact: true })
  await tabTo(page, retryList)
  failList = false
  await retryList.press("Enter")
  const select = page.getByLabel("Account", { exact: true })
  await expect(select.locator("option")).toHaveCount(2)
  await tabTo(page, select)
  await select.press("Home")
  await select.press("ArrowDown")
  await select.press("Enter")
  await expect(select).toHaveValue(String(existing.id))
  const reveal = page.getByRole("button", { name: "Create new account", exact: true })
  await tabTo(page, reveal)
  await reveal.press("Enter")
  const input = page.getByLabel("New account name", { exact: true })
  await tabTo(page, input)
  await page.keyboard.type(existing.name)
  const create = page.getByRole("button", { name: "Create account", exact: true })
  await tabTo(page, create)
  await create.press("Enter")
  const useExisting = page.getByRole("button", { name: "Select existing account", exact: true })
  await tabTo(page, useExisting)
  await useExisting.press("Enter")
  await expect(select).toHaveValue(String(existing.id))
  await expect(select).toBeFocused()
  await tabTo(page, reveal)
  await reveal.press("Enter")
  await tabTo(page, input)
  await page.keyboard.type("Fictional keyboard created")
  await tabTo(page, create)
  await create.press("Enter")
  await expect(select.locator("option:checked")).toHaveText("Fictional keyboard created")
  await expect(select).toBeFocused()
  await tabTo(page, reveal)
  await reveal.press("Enter")
  await tabTo(page, input)
  await page.keyboard.type("Fictional keyboard retry")
  failCreation = true
  await tabTo(page, create)
  await create.press("Enter")
  const check = page.getByRole("button", { name: "Check saved account creation", exact: true })
  await tabTo(page, check)
  await check.press("Enter")
  const retry = page.getByRole("button", { name: "Retry account creation", exact: true })
  await tabTo(page, retry)
  failCreation = false
  await retry.press("Enter")
  await expect(select.locator("option:checked")).toHaveText("Fictional keyboard retry")
  await expect(select).toBeFocused()
  expect(await savedAccounts(api, productionUrl)).toHaveLength(3)
})
