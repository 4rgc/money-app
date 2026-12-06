import type { createApiClient } from "../../lib/api/client.ts"
import type { MerchantOptions, MerchantReviewGroup, MerchantReviewInfo } from "../../lib/api/merchant-review.ts"

export type MerchantApi = Pick<ReturnType<typeof createApiClient>, "merchantReviewInfo" | "merchantReviewGroups" | "merchantOptions" | "decideMerchant" | "exportMerchantReview">
export type Action = "confirm_candidate" | "missing_merchant" | "uncertain"
export type Draft = {
  name: string
  search: string
  knownGroup: string
  evaluationGroup: string
  candidate: string
  acknowledged: boolean
}
export const emptyDraft = (): Draft => ({ name: "", search: "", knownGroup: "", evaluationGroup: "", candidate: "", acknowledged: false })
export type Write = {
  id: string
  action: Action
  revision: number
  name: string
  group: string
  status: "pending" | "uncertain"
}
export type State = {
  info: MerchantReviewInfo | null
  groups: MerchantReviewGroup[]
  total: number
  status: string
  country: string
  offset: number
  selected: string
  drafts: Record<string, Draft>
  options: MerchantOptions | null
  optionsSearch: string
  loading: boolean
  optionsLoading: boolean
  message: string
  write: Write | null
  recovering: boolean
}

/** Current group state does not expose candidate/group IDs. Never infer those. */
export function recoveryMatches(write: Write, group: MerchantReviewGroup): boolean {
  if (group.revision !== write.revision + 1 || group.status !== "uncertain" || group.confirmed_occurrences !== 0) return false
  if (write.action === "uncertain") return !group.merchant_name && !group.merchant_group_display_name
  if (write.action === "missing_merchant" && !write.group) {
    return group.merchant_name === write.name && group.merchant_group_display_name === write.name
  }
  return false
}
