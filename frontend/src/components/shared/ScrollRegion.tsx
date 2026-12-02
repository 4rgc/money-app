import { useLayoutEffect, useRef, type ReactNode } from "react"
import { getScrollRegionMaxHeight, updateScrollRegionStyles } from "./scrollRegion"
import { getRenderedScale } from "./viewportGeometry"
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
        const zoom = getRenderedScale(region)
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

    const mutationObserver = new MutationObserver(update)
    mutationObserver.observe(region, {
      childList: true, subtree: true, characterData: true,
    })
    const onRootStyleChange = () => {
      const wasAtDocumentBottom =
        window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1
      update()
      if (wasAtDocumentBottom) requestAnimationFrame(() => requestAnimationFrame(() => {
        window.scrollTo(0, document.documentElement.scrollHeight)
      }))
    }
    const rootStyleObserver = new MutationObserver(onRootStyleChange)
    rootStyleObserver.observe(document.documentElement, {
      attributes: true, attributeFilter: ["style"],
    })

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
      mutationObserver?.disconnect()
      rootStyleObserver.disconnect()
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
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === "Home" || event.key === "End") {
          event.preventDefault()
          event.currentTarget.scrollTop = event.key === "Home" ? 0 : event.currentTarget.scrollHeight
        }
      }}
      className={["min-w-0 overflow-auto p-1 focus-visible:outline-2 focus-visible:outline-foreground", className]
        .filter(Boolean)
        .join(" ")}
      style={{ maxBlockSize: "min(55dvh, 32rem)" }}
    >
      {children}
    </div>
  )
}
