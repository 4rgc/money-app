import { array, ContractError, integer, object, oneOf, positiveId, text } from "./contract.ts"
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
import type { TypeRulePreview, TypeRuleUpdate } from "./categorization.ts"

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
    transactionTypeRules: () => get("/api/transaction-type-rules", value => {
      const rows = array(object(value).rules, raw => {
        const rule = object(raw)
        if (rule.match_scope !== "exact" && rule.match_scope !== "branches") throw new ContractError()
        const match_scope: "exact" | "branches" = rule.match_scope
        const active = integer(rule.active)
        if (active !== 0 && active !== 1) throw new ContractError()
        return {
          id: positiveId(rule.id), description: text(rule.description),
          account_scope: text(rule.account_scope), institution_scope: text(rule.institution_scope),
          source_type_scope: rule.source_type_scope === undefined ? "" : text(rule.source_type_scope),
          country_scope: rule.country_scope === undefined ? "" : text(rule.country_scope),
          direction_scope: rule.direction_scope === undefined ? "" : text(rule.direction_scope),
          kind: oneOf(rule.kind, ["unreviewed", "expense", "income", "transfer", "paypal_transfer", "investment", "contribution"] as const),
          active: active as 0 | 1, revision: positiveId(rule.revision),
          match_scope,
        }
      })
      if (new Set(rows.map(rule => rule.id)).size !== rows.length) throw new ContractError()
      return rows
    }),
    previewTransactionTypeRule: (payload: Record<string, unknown>) =>
      typeRuleChange(post, "/api/transaction-type-rules/preview", payload, false) as unknown as Promise<ApiResult<TypeRulePreview>>,
    updateTransactionTypeRule: (payload: Record<string, unknown>) =>
      typeRuleChange(post, "/api/transaction-type-rules/update", payload, true) as unknown as Promise<ApiResult<TypeRuleUpdate>>,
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

function typeRuleChange(
  post: Requests["post"],
  path: string,
  payload: Record<string, unknown>,
  update: boolean,
) {
  const allowed = ["rule_id", "revision", "action", "kind", ...(update ? ["preview_token"] : [])]
  if (Object.keys(payload).some(key => !allowed.includes(key)) ||
      !Number.isSafeInteger(payload.rule_id) || Number(payload.rule_id) < 1 ||
      !Number.isSafeInteger(payload.revision) || Number(payload.revision) < 1 ||
      !["update_type", "disable"].includes(String(payload.action)) ||
       (payload.action === "update_type" && !["unreviewed", "expense", "income", "transfer", "paypal_transfer", "investment", "contribution"].includes(String(payload.kind))) ||
      (payload.action === "disable" && "kind" in payload) ||
      (update && (typeof payload.preview_token !== "string" || !payload.preview_token))) {
    throw new Error("Invalid transaction type rule change.")
  }
  return post(path, value => {
    const item = object(value), action = payload.action as "update_type" | "disable"
    const ruleId = positiveId(item.rule_id), revision = positiveId(item.revision)
    if (ruleId !== payload.rule_id || (update ? revision !== Number(payload.revision) + 1 : revision !== Number(payload.revision)) ||
        item.action !== action ||
        (action === "update_type" && (item.kind !== payload.kind || item.kind === undefined)) ||
        (action === "disable" && item.kind !== undefined)) throw new ContractError()
    if (!update) {
      const impacts = object(item.impacts)
      if (typeof item.preview_token !== "string" || !item.preview_token) throw new ContractError()
      return { rule_id: ruleId, revision, action, ...(item.kind === undefined ? {} : { kind: oneOf(item.kind, ["unreviewed", "expense", "income", "transfer", "paypal_transfer", "investment", "contribution"] as const) }), preview_token: item.preview_token,
        impacts: { pending: integer(impacts.pending), derived: integer(impacts.derived), protected: integer(impacts.protected) } }
    }
    const active = integer(item.active)
    if (active !== (action === "disable" ? 0 : 1)) throw new ContractError()
    return { rule_id: ruleId, revision, action, ...(item.kind === undefined ? {} : { kind: oneOf(item.kind, ["unreviewed", "expense", "income", "transfer", "paypal_transfer", "investment", "contribution"] as const) }), active }
  }, payload)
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
