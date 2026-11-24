import * as React from "react"

const MOBILE_BREAKPOINT = 1024
const MEDIA_QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`

export function useIsMobile() {
  const subscribe = React.useCallback((onChange: () => void) => {
    const mediaQuery = window.matchMedia(MEDIA_QUERY)
    mediaQuery.addEventListener("change", onChange)
    return () => mediaQuery.removeEventListener("change", onChange)
  }, [])

  const getSnapshot = React.useCallback(
    () => window.matchMedia(MEDIA_QUERY).matches,
    [],
  )

  return React.useSyncExternalStore(subscribe, getSnapshot, () => false)
}
