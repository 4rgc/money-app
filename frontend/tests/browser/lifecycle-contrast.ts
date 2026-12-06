import { expect, type Locator } from "@playwright/test"

export async function lifecycleContrast(scope: Locator) {
  const measurements = await scope.evaluate(root => {
    const context = document.createElement("canvas").getContext("2d")!
    const rgba = (value: string) => {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = value; context.fillRect(0, 0, 1, 1)
      return [...context.getImageData(0, 0, 1, 1).data].map((value, index) => index === 3 ? value / 255 : value)
    }
    const over = (front: number[], back: number[]) => front.slice(0, 3)
      .map((value, index) => value * front[3] + back[index] * (1 - front[3])).concat(1)
    const luminance = (color: number[]) => color.slice(0, 3).map(value => {
      const channel = value / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0)
    const ratio = (first: number[], second: number[]) =>
      (Math.max(luminance(first), luminance(second)) + 0.05) / (Math.min(luminance(first), luminance(second)) + 0.05)
    const background = (element: Element | null) => {
      const layers: number[][] = []
      for (let parent = element; parent; parent = parent.parentElement) layers.unshift(rgba(getComputedStyle(parent).backgroundColor))
      return layers.reduce((back, front) => over(front, back), [255, 255, 255, 1])
    }
    return [...root.querySelectorAll("button,p,label,summary,h3,dt,dd,a[href]")].filter(element =>
      element.getClientRects().length && !element.matches(":disabled")).map(element => {
      const style = getComputedStyle(element), back = background(element), parent = background(element.parentElement)
      const large = parseFloat(style.fontSize) >= 24 || parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700
      return { text: element.textContent?.trim().slice(0, 100), text_ratio: ratio(over(rgba(style.color), back), back),
        outline_color: style.outlineColor, outline_style: style.outlineStyle,
        contains_focus: element.matches(":focus-within"), focused: element.matches(":focus-visible"), background: back,
        minimum: large ? 3 : 4.5, button: element.matches("button"),
        focus_ratio: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2
          ? ratio(over(rgba(style.outlineColor), parent), parent) : null,
        boundary_ratio: Math.max(ratio(back, parent),
          parseFloat(style.borderTopWidth) > 0 ? ratio(over(rgba(style.borderTopColor), back), parent) : 1) }
    })
  })
  expect(measurements.length).toBeGreaterThan(0)
  for (const item of measurements) {
    expect.soft(item.text_ratio, `${item.text}: text contrast`).toBeGreaterThanOrEqual(item.minimum)
    if (item.button) expect.soft(item.boundary_ratio, `${item.text}: control boundary`).toBeGreaterThanOrEqual(3)
    if (item.focus_ratio !== null) expect.soft(item.focus_ratio, `${item.text}: visible focus`).toBeGreaterThanOrEqual(3)
  }
  return measurements
}
