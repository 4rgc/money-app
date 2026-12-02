import assert from "node:assert/strict"
import test from "node:test"
import {
  getScrollRegionMaxHeight,
  updateScrollRegionStyles,
} from "../src/components/shared/scrollRegion.ts"

test("uses all available space below an on-screen region at ordinary viewport heights", () => {
  assert.equal(getScrollRegionMaxHeight({
    top: 180,
    viewportHeight: 800,
    reserve: 80,
  }), 540)
  assert.equal(getScrollRegionMaxHeight({
    top: 180,
    viewportHeight: 900,
    reserve: 80,
  }), 640)
  assert.equal(getScrollRegionMaxHeight({
    top: 180,
    viewportHeight: 1080,
    reserve: 80,
  }), 820)
  assert.equal(getScrollRegionMaxHeight({
    top: 600,
    viewportHeight: 800,
    reserve: 80,
  }), 120)
  assert.equal(getScrollRegionMaxHeight({
    top: 0,
    viewportHeight: 60,
    reserve: 0,
  }), 60)
})

test("uses the remaining tall-screen space instead of the short-screen fallback cap", () => {
  assert.equal(getScrollRegionMaxHeight({
    top: 180,
    viewportHeight: 1200,
    reserve: 80,
  }), 940)
  assert.equal(getScrollRegionMaxHeight({
    top: 180,
    viewportHeight: 1600,
    reserve: 80,
  }), 1340)
})

test("uses a small capped fallback when a region is fully offscreen", () => {
  assert.equal(getScrollRegionMaxHeight({
    top: 900,
    viewportHeight: 800,
    reserve: 80,
  }), 96)
  assert.equal(getScrollRegionMaxHeight({
    top: 900,
    viewportHeight: 120,
    reserve: 80,
  }), 66)
})

test("uses the reduced visual viewport and handles an unavailable viewport", () => {
  assert.equal(getScrollRegionMaxHeight({
    top: 100,
    viewportHeight: 400,
    visualOffsetTop: 50,
    reserve: 80,
  }), 270)
  assert.equal(getScrollRegionMaxHeight({
    top: 0,
    viewportHeight: 0,
    reserve: 80,
  }), 0)
})

test("produces no follow-up attribute mutations when a measurement settles", () => {
  const region = {
    style: { maxBlockSize: "" },
    dataset: {} as { overflowY?: string; overflowX?: string },
  }
  let mutationCount = 0
  mutationCount += updateScrollRegionStyles(region, "220px", true, false)
  mutationCount += updateScrollRegionStyles(region, "220px", true, false)
  mutationCount += updateScrollRegionStyles(region, "220px", true, false)
  assert.equal(mutationCount, 3)
  assert.equal(region.style.maxBlockSize, "220px")
  assert.equal(region.dataset.overflowY, "true")
  assert.equal(region.dataset.overflowX, "false")
})

test("keeps max height in logical CSS pixels when root zoom is 200 percent", () => {
  assert.equal(getScrollRegionMaxHeight({
    top: 100,
    viewportHeight: 800,
    reserve: 80,
    zoom: 2,
  }), 270)
  assert.equal(getScrollRegionMaxHeight({
    top: 1000,
    viewportHeight: 800,
    reserve: 80,
    zoom: 2,
  }), 96)
})
