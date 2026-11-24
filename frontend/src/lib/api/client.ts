import { createCategorizationClient } from "./categorization-client.ts"
import { createLedgerClient } from "./ledger-client.ts"
import { createMerchantReviewClient } from "./merchant-review-client.ts"
import { createApiTransport } from "./transport.ts"

export type { ApiResult } from "./transport.ts"

export type ApiClientOptions = {
  fetcher?: typeof fetch
  timeoutMs?: number
}

/**
 * Composes route-family clients over one transport. Creating the client performs
 * no I/O; screens must explicitly invoke a method.
 */
export function createApiClient(options: ApiClientOptions = {}) {
  const transport = createApiTransport({
    fetcher: options.fetcher ?? fetch,
    timeoutMs: options.timeoutMs ?? 15_000,
  })
  return {
    ...createLedgerClient(transport),
    ...createCategorizationClient(transport),
    ...createMerchantReviewClient(transport),
  }
}
