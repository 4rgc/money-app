import assert from "node:assert/strict"
import { test } from "node:test"
import { getPopoverPosition, getRenderedScale } from "../src/components/shared/viewportGeometry.ts"

test("popover uses rendered element scale for CSS viewport dimensions at 200 percent zoom", () => {
  const zoom = getRenderedScale({
    getBoundingClientRect: () => ({ width: 272, height: 88 }),
    offsetWidth: 136,
    offsetHeight: 44,
  })
  const position = getPopoverPosition({
    anchorRight: 740,
    anchorBottom: 192,
    viewportLeft: 0,
    viewportTop: 0,
    viewportWidth: 768,
    viewportHeight: 900,
    zoom,
  })

  assert.deepEqual(position, { width: 352, left: 16, top: 104, maxHeight: 330 })
  const viewportWidth = 768 / 2
  assert.ok(position.left >= 0)
  assert.ok(position.left + position.width <= viewportWidth)
  assert.ok(position.top >= 0)
  assert.ok(position.top <= 900 / 2 - 240)
})

test("popover keeps its normal maximum width without zoom", () => {
  assert.deepEqual(getPopoverPosition({
    anchorRight: 760,
    anchorBottom: 80,
    viewportWidth: 1024,
    viewportHeight: 768,
  }), { width: 416, left: 344, top: 88, maxHeight: 664 })
})

test("rendered scale falls back safely when an element has no measurable dimensions", () => {
  assert.equal(getRenderedScale({
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    offsetWidth: 0,
    offsetHeight: 0,
  }), 1)
})
