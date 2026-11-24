import { useLayoutEffect, useRef } from "react"
import type { PurchaseSessionState } from "./purchase-store"

export function usePurchaseFocus(state: PurchaseSessionState, scope: string) {
  const captured = useRef<{ control: Element; token: number } | null>(null)
  useLayoutEffect(() => {
    if (scope !== "ledger") { captured.current = null; return }
    if (state.operation?.status === "pending" && !captured.current) {
      const control = document.activeElement
      if (control?.closest('[aria-label="Transactions in this group"]')) {
        captured.current = { control, token: state.refreshToken }
      }
    }
    if (!state.operation && captured.current) {
      const previous = captured.current
      captured.current = null
      if (state.refreshToken > previous.token &&
        (document.activeElement === document.body || document.activeElement === previous.control)) {
        const target = document.querySelector<HTMLElement>("[data-purchase-disclosure]") ??
          document.getElementById("review-queue-heading")
        target?.focus()
      }
    }
  }, [scope, state.operation, state.refreshToken])
}
