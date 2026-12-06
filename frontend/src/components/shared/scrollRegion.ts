export type ScrollRegionSpace = {
  top: number
  viewportHeight: number
  visualOffsetTop?: number
  reserve: number
  zoom?: number
  fallbackMax?: number
  minimum?: number
}

export function getScrollRegionMaxHeight({
  top,
  viewportHeight,
  visualOffsetTop = 0,
  reserve,
  zoom = 1,
  fallbackMax = 512,
  minimum = 96,
}: ScrollRegionSpace): number {
  const viewport = Math.max(0, viewportHeight)
  if (viewport === 0) return 0

  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const viewportBottom = viewport + visualOffsetTop
  const viewportCap = Math.min(viewport * 0.55, fallbackMax * safeZoom)
  const logicalViewport = viewport / safeZoom
  const minimumHeight = Math.min(minimum, logicalViewport)
  const fallbackHeight = Math.min(minimum * safeZoom, viewportCap) / safeZoom
  if (top >= viewportBottom) return Math.floor(fallbackHeight)

  const availableHeight = (
    viewportBottom - Math.max(top, visualOffsetTop) - reserve * safeZoom
  ) / safeZoom
  return Math.floor(Math.min(
    logicalViewport,
    Math.max(minimumHeight, availableHeight),
  ))
}

export type ScrollRegionStyleTarget = {
  style: { maxBlockSize: string }
  dataset: { overflowY?: string; overflowX?: string }
}

export function updateScrollRegionStyles(
  region: ScrollRegionStyleTarget,
  maxBlockSize: string,
  overflowY: boolean,
  overflowX: boolean,
): number {
  let mutations = 0
  const nextY = String(overflowY)
  const nextX = String(overflowX)
  if (region.style.maxBlockSize !== maxBlockSize) {
    region.style.maxBlockSize = maxBlockSize
    mutations += 1
  }
  if (region.dataset.overflowY !== nextY) {
    region.dataset.overflowY = nextY
    mutations += 1
  }
  if (region.dataset.overflowX !== nextX) {
    region.dataset.overflowX = nextX
    mutations += 1
  }
  return mutations
}
