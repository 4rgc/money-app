import { ContractError, integer, positiveId } from "./contract.ts"
import { parsePurchaseReceipt, parsePurchaseState, parseReviewTransactions, validatePurchaseSave, validateReviewTransactionQuery, type PurchaseSave } from "./review-transactions.ts"
import {
  canonicalCategories,
  parseApprovalResult,
  parseCategorizationInfo,
  parseGroupPage,
  parseJob,
  parseRuleChange,
  parseRules,
  parseStartedJob,
  validateApprovalRequest,
} from "./categorization.ts"
import type { ApiResult } from "./transport.ts"

type Requests = {
  get: <T>(path: string, parse: (value: unknown) => T) => Promise<ApiResult<T>>
  post: <T>(
    path: string,
    parse: (value: unknown) => T,
    body: Record<string, unknown>
  ) => Promise<ApiResult<T>>
}

export function createCategorizationClient({ get, post }: Requests) {
  return {
    savePurchaseCategory: (input: PurchaseSave) => {
      validatePurchaseSave(input)
      return post("/api/categorization/transaction-category", value => {
        const receipt = parsePurchaseReceipt(value)
        if (receipt.transaction_id !== input.transaction_id || receipt.category !== input.category ||
          receipt.review_version !== input.review_version + 1 || !receipt.manual_override ||
          receipt.operation_id !== input.operation_id || receipt.group_id !== input.group_id ||
          receipt.group_revision !== input.revision + 1) throw new ContractError()
        return receipt
      }, { ...input })
    },
    purchaseCategoryState: (id: number) => {
      positiveId(id)
      return get(`/api/categorization/transaction-category?transaction_id=${id}`, value => {
        const state = parsePurchaseState(value)
        if (state.transaction_id !== id) throw new ContractError()
        return state
      })
    },
    reviewTransactions: (groupId: string, revision: number, offset = 0, limit = 20) => {
      validateReviewTransactionQuery(groupId, revision, offset, limit)
      return get(
        `/api/categorization/transactions?group_id=${groupId}&revision=${revision}&offset=${offset}&limit=${limit}`,
        value => {
          const page = parseReviewTransactions(value)
          if (page.group_id !== groupId || page.revision !== revision || page.offset !== offset ||
            page.transactions.length !== Math.min(limit, Math.max(0, page.total - offset))) throw new ContractError()
          return page
        },
      )
    },
    categorizationInfo: () =>
      get("/api/categorization/info", parseCategorizationInfo),
    categorizationJob: (id: string) => {
      if (!id || id.length > 100)
        throw new Error("Invalid categorization job ID.")
      return get(
        `/api/categorization/job?id=${encodeURIComponent(id)}`,
        parseJob
      )
    },
    categorizationGroups: (
      source: "ledger" | "samples",
      status = "proposed",
      offset = 0,
      limit = 20,
      sampleFingerprint?: string
    ) => {
      requireContext(source, sampleFingerprint)
      if (
        ![
          "pending",
          "proposed",
          "exceptions",
          "all",
          "approved",
          "skipped",
          "stale",
        ].includes(status) ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > 1_000_000 ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 100
      )
        throw new Error("Invalid categorization group filters.")
      return get(
        `/api/categorization/groups?source=${source}&status=${encodeURIComponent(status)}&offset=${offset}&limit=${limit}`,
        parseGroupPage
      )
    },
    startCategorization: (
      source: "ledger" | "samples" = "ledger",
      limit = 1000,
      sampleFingerprint?: string
    ) => {
      requireContext(source, sampleFingerprint)
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
        throw new Error("Invalid categorization limit.")
      }
      return post("/api/categorization/start", parseStartedJob, {
        source,
        limit,
      })
    },
    approveCategorization: (payload: unknown, sampleFingerprint?: string) => {
      const request = validateApprovalRequest(payload)
      requireContext(request.source, sampleFingerprint)
      return post("/api/categorization/approve", parseApprovalResult, request)
    },
    categorizationRules: (
      source: "ledger" | "samples" = "ledger",
      sampleFingerprint?: string
    ) => {
      requireContext(source, sampleFingerprint)
      return get(`/api/categorization/rules?source=${source}`, parseRules)
    },
    previewRuleChange: (
      payload: Record<string, unknown>,
      sampleFingerprint?: string
    ) => {
      requireContext(payload.source, sampleFingerprint)
      return post(
        "/api/categorization/rules/preview",
        parseRuleChange,
        validateRuleChange(payload, false)
      )
    },
    applyRuleChange: (
      payload: Record<string, unknown>,
      sampleFingerprint?: string
    ) => {
      requireContext(payload.source, sampleFingerprint)
      return post(
        "/api/categorization/rules/update",
        parseRuleChange,
        validateRuleChange(payload, true)
      )
    },
  }
}

function requireContext(source: unknown, sampleFingerprint?: string): void {
  if (source === "samples") {
    if (!sampleFingerprint || !/^[a-f0-9]{64}$/.test(sampleFingerprint)) {
      throw new Error("Current sample fingerprint is required.")
    }
  } else if (source === "ledger") {
    if (sampleFingerprint !== undefined)
      throw new Error("Ledger requests cannot use a sample fingerprint.")
  } else {
    throw new Error("Invalid categorization source.")
  }
}

function validateRuleChange(
  payload: Record<string, unknown>,
  update: boolean
): Record<string, unknown> {
  if (positiveId(payload.rule_id) < 1 || integer(payload.revision) < 1)
    throw new Error("Invalid rule revision.")
  if (
    !["update_category", "disable", "exclude_alias", "update_scope"].includes(
      String(payload.action)
    )
  ) {
    throw new Error("Invalid rule action.")
  }
  if (
    update &&
    (typeof payload.preview_token !== "string" ||
      !payload.preview_token ||
      payload.preview_token.length > 200)
  )
    throw new Error("A current preview is required.")
  if (
    payload.action === "update_category" &&
    (typeof payload.category !== "string" ||
      payload.category.length < 1 ||
      payload.category.length > 100 ||
      !canonicalCategories.some((category) => category === payload.category))
  )
    throw new Error("Choose a canonical category.")
  if (
    payload.action === "update_scope" &&
    payload.match_scope !== "exact" &&
    payload.match_scope !== "branches"
  )
    throw new Error("Choose a supported rule scope.")
  if (payload.action === "exclude_alias" && positiveId(payload.alias_id) < 1) {
    throw new Error("Choose a valid alias.")
  }
  const requiredFields: Record<string, string[]> = {
    update_category: ["category"],
    disable: [],
    exclude_alias: ["alias_id"],
    update_scope: ["match_scope"],
  }
  const required = requiredFields[String(payload.action)] ?? []
  const optionalKeys = [
    "source",
    "rule_id",
    "revision",
    "action",
    ...(update ? ["preview_token"] : []),
  ]
  if (
    Object.keys(payload).some(
      (key) => !optionalKeys.includes(key) && !required.includes(key)
    ) ||
    required.some((key) => !(key in payload))
  )
    throw new Error("Rule change fields do not match the selected action.")
  return payload
}
