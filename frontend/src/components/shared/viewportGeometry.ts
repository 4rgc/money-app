export type PopoverPosition = {
  width: number
  left: number
  top: number
  maxHeight: number
}

export function getRenderedScale(element: {
  getBoundingClientRect(): { width: number; height: number }
  offsetWidth: number
  offsetHeight: number
}): number {
  const rect = element.getBoundingClientRect()
  const widthScale = element.offsetWidth > 0 ? rect.width / element.offsetWidth : 0
  const heightScale = element.offsetHeight > 0 ? rect.height / element.offsetHeight : 0
  const scale = Number.isFinite(widthScale) && widthScale > 0 ? widthScale : heightScale
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

export function getPopoverPosition({
  anchorRight,
  anchorBottom,
  viewportLeft = 0,
  viewportTop = 0,
  viewportWidth,
  viewportHeight,
  zoom = 1,
  maxWidth = 416,
  gutter = 16,
  minimumPanelHeight = 240,
}: {
  anchorRight: number
  anchorBottom: number
  viewportLeft?: number
  viewportTop?: number
  viewportWidth: number
  viewportHeight: number
  zoom?: number
  maxWidth?: number
  gutter?: number
  minimumPanelHeight?: number
}): PopoverPosition {
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const logicalViewportLeft = viewportLeft / scale
  const logicalViewportTop = viewportTop / scale
  const logicalViewportWidth = viewportWidth / scale
  const logicalViewportHeight = viewportHeight / scale
  const logicalAnchorRight = anchorRight / scale
  const logicalAnchorBottom = anchorBottom / scale
  const safeGutter = Math.min(gutter, logicalViewportWidth / 2)
  const width = Math.max(0, Math.min(maxWidth, logicalViewportWidth - safeGutter * 2))
  const left = Math.max(logicalViewportLeft + safeGutter,
    Math.min(logicalAnchorRight - width,
      logicalViewportLeft + logicalViewportWidth - width - safeGutter))
  const minTop = logicalViewportTop + 8
  const maxTop = Math.max(minTop, logicalViewportTop + logicalViewportHeight - minimumPanelHeight)
  const top = Math.max(minTop, Math.min(logicalAnchorBottom + 8, maxTop))
  const maxHeight = Math.max(0,
    logicalViewportTop + logicalViewportHeight - top - safeGutter)
  return { width, left, top, maxHeight }
}
