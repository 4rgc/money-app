import {
  parseMerchantDecision,
  parseMerchantOptions,
  parseMerchantReviewGroups,
  parseMerchantReviewInfo,
  validateMerchantDecision,
} from "./merchant-review.ts"
import type { ApiResult } from "./transport.ts"

type Requests = {
  get: <T>(path: string, parse: (value: unknown) => T) => Promise<ApiResult<T>>
  post: <T>(
    path: string,
    parse: (value: unknown) => T,
    body: Record<string, unknown>
  ) => Promise<ApiResult<T>>
  fetcher: typeof fetch
  timeoutMs: number
}

export function createMerchantReviewClient({
  get,
  post,
  fetcher,
  timeoutMs,
}: Requests) {
  return {
    merchantReviewInfo: () =>
      get("/api/merchant-review/info", parseMerchantReviewInfo),
    merchantReviewGroups: (
      status = "pending",
      country = "",
      offset = 0,
      limit = 20
    ) => {
      if (
        !["pending", "confirmed", "uncertain", "all"].includes(status) ||
        !["", "CA", "JP"].includes(country) ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > 1_000_000 ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 20
      )
        throw new Error("Invalid merchant review filters.")
      return get(
        `/api/merchant-review/groups?status=${encodeURIComponent(status)}&country=${country}&offset=${offset}&limit=${limit}`,
        parseMerchantReviewGroups
      )
    },
    merchantOptions: (id: string, search = "") => {
      if (
        !id ||
        id.length > 100 ||
        search.length > 200 ||
        (search !== "" && !search.trim())
      ) {
        throw new Error("Invalid merchant review search.")
      }
      return get(
        `/api/merchant-review/options?id=${encodeURIComponent(id)}&search=${encodeURIComponent(search)}`,
        parseMerchantOptions
      )
    },
    decideMerchant: (payload: unknown) =>
      post(
        "/api/merchant-review/decide",
        parseMerchantDecision,
        validateMerchantDecision(payload)
      ),
    async exportMerchantReview(): Promise<ApiResult<{ csv: string }>> {
      const controller = new AbortController()
      const timeout = globalThis.setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await fetcher("/api/merchant-review/export", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: controller.signal,
        })
        if (!response.ok) {
          return {
            status: "failed",
            message: "The local service could not complete the request.",
            retryable: response.status >= 500,
          }
        }
        const origin = globalThis.location?.origin ?? "http://127.0.0.1"
        if (
          response.redirected ||
          new URL(response.url).origin !== origin ||
          !response.headers
            .get("content-type")
            ?.toLowerCase()
            .startsWith("text/csv")
        )
          return {
            status: "failed",
            message: "The local service returned an invalid export.",
            retryable: false,
          }
        return { status: "ok", value: { csv: await response.text() } }
      } catch {
        return {
          status: "failed",
          message: "Could not download the local export.",
          retryable: true,
        }
      } finally {
        globalThis.clearTimeout(timeout)
      }
    },
  }
}
