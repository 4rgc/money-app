import { useEffect, useRef } from "react"
import { RemovedControlFocus } from "./focus-return"

export function useControlFocus() {
  const guard = useRef(new RemovedControlFocus<EventTarget>())
  useEffect(() => {
    const focus = guard.current
    const observe = (event: Event) => {
      if (event.target && event.target !== document.body) focus.interaction(event.target)
    }
    const keyboard = (event: KeyboardEvent) => { if (event.key === "Tab") focus.cancel() }
    const cancel = () => focus.cancel()
    document.addEventListener("focusin", observe)
    document.addEventListener("pointerdown", observe, true)
    document.addEventListener("keydown", keyboard, true)
    window.addEventListener("blur", cancel)
    return () => {
      focus.cancel()
      document.removeEventListener("focusin", observe)
      document.removeEventListener("pointerdown", observe, true)
      document.removeEventListener("keydown", keyboard, true)
      window.removeEventListener("blur", cancel)
    }
  }, [])
  return guard
}
