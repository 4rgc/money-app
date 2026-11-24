import { useLayoutEffect, useRef, type ReactNode } from "react"
import { getScrollRegionMaxHeight, updateScrollRegionStyles } from "./scrollRegion"
import "./ScrollRegion.css"

type ScrollRegionProps = {
  label: string
  children: ReactNode
  className?: string
  reserve?: number
}

export function ScrollRegion({
  label,
  children,
  className,
  reserve = 80,
}: ScrollRegionProps) {
  const regionRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const region = regionRef.current
    if (!region) return

    let frame = 0
    let ownLayoutFrame = 0
    let ownLayoutChange = false
    const markOwnLayoutChange = () => {
      ownLayoutChange = true
      cancelAnimationFrame(ownLayoutFrame)
      ownLayoutFrame = requestAnimationFrame(() => { ownLayoutChange = false })
    }
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const visual = window.visualViewport
        const viewportHeight = visual?.height ?? window.innerHeight
        const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1
        const maximum = getScrollRegionMaxHeight({
          top: region.getBoundingClientRect().top,
          viewportHeight,
          visualOffsetTop: visual?.offsetTop ?? 0,
          reserve,
          zoom,
        })
        const maxBlockSize = `${maximum}px`
        const boundChanged = region.style.maxBlockSize !== maxBlockSize
        updateScrollRegionStyles(
          region,
          maxBlockSize,
          region.scrollHeight > region.clientHeight + 1,
          region.scrollWidth > region.clientWidth + 1,
        )
        if (boundChanged) markOwnLayoutChange()
      })
    }

    const parent = region.parentElement
    const resizeObserver = new ResizeObserver(() => {
      if (!ownLayoutChange) update()
    })
    resizeObserver.observe(region)
    if (parent) resizeObserver.observe(parent)
    const mutationObserver = parent
      ? new MutationObserver((records) => {
        if (records.some((record) => record.target !== region || record.type !== "attributes"))
          update()
      })
      : undefined
    mutationObserver?.observe(parent!, { childList: true, subtree: true, attributes: true })

    const onScroll = (event: Event) => {
      const target = event.target
      if (target instanceof Node && region.contains(target)) return
      if (ownLayoutChange) return
      update()
    }
    window.addEventListener("resize", update)
    window.addEventListener("scroll", onScroll, true)
    window.visualViewport?.addEventListener("resize", update)
    window.visualViewport?.addEventListener("scroll", update)
    update()

    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(ownLayoutFrame)
      resizeObserver.disconnect()
      mutationObserver?.disconnect()
      window.removeEventListener("resize", update)
      window.removeEventListener("scroll", onScroll, true)
      window.visualViewport?.removeEventListener("resize", update)
      window.visualViewport?.removeEventListener("scroll", update)
    }
  }, [reserve])

  return (
    <div
      ref={regionRef}
      role="region"
      aria-label={label}
      tabIndex={0}
      data-scroll-region
      className={["min-w-0 overflow-auto p-1 focus-visible:outline-2 focus-visible:outline-foreground", className]
        .filter(Boolean)
        .join(" ")}
      style={{ maxBlockSize: "min(55dvh, 32rem)" }}
    >
      {children}
    </div>
  )
}
