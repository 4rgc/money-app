import type { PurchaseFilter } from "../../../lib/api/currency-matching.ts"
import { purchaseStatesFilter } from "../../../lib/api/currency-matching.ts"

export function reviewHashParams(hash = window.location.hash): URLSearchParams {
  return new URLSearchParams(hash.split("?")[1] ?? "")
}
export function requestedPurchase(hash?: string): string | null {
  const value = reviewHashParams(hash).get("paypal-purchase") ?? ""
  return /^[a-f0-9]{64}:[a-f0-9]{64}$/.test(value) ? value : null
}
export function requestedFilter(hash?: string): PurchaseFilter | null {
  const value = reviewHashParams(hash).get("paypal-purchases")
  return purchaseStatesFilter.find(entry => entry === value) ?? null
}
export function purchaseLink(key: string) {
  return `#review?paypal-purchase=${key}`
}
export function filterLink(filter: PurchaseFilter) {
  return `#review?paypal-purchases=${filter}`
}
