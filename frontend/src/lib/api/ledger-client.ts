import {
  parseImportCommit,
  parseImportPreview,
  parseMerchantResolution,
  parseMerchantRuleSave,
  parseMerchants,
  parseReport,
  parseSummary,
  parseTransactions,
  parseTransactionSource,
  parseUpdateResult,
  parseUserMerchant,
  validateReviewFields,
  type ReviewFields,
} from "./ledger.ts"
import type { ApiResult } from "./transport.ts"
import { ContractError, object, positiveId } from "./contract.ts"
import { operationId, parseAccounts, parseCreation, parseCreationReceipt } from "./accounts.ts"

type Requests = {
  get: <T>(path: string, parse: (value: unknown) => T) => Promise<ApiResult<T>>
  post: <T>(
    path: string,
    parse: (value: unknown) => T,
    body: Record<string, unknown>
  ) => Promise<ApiResult<T>>
}

export function createLedgerClient({ get, post }: Requests) {
  return {
    accounts: () => get("/api/accounts", parseAccounts),
    createAccount: (name: string, operation_id: string) => {
      operationId(operation_id)
      if (typeof name !== "string" || !name.trim() || name !== name.trim() || name.length > 100)
        throw new Error("Enter an account name of at most 100 characters.")
      return post("/api/accounts", value => {
        const result = parseCreation(value)
        if (result.account.name !== name || (result.status === "created" && result.operation_id !== operation_id))
          throw new ContractError()
        return result
      }, { name, operation_id })
    },
    accountCreation: (operation_id: string) => {
      operationId(operation_id)
      return get(`/api/accounts/creation?operation_id=${operation_id}`, value => {
        const result = parseCreationReceipt(value)
        if (result.operation_id !== operation_id) throw new ContractError()
        return result
      })
    },
    transactions: () => get("/api/transactions", parseTransactions),
    transactionSource: (id: number) => {
      positiveId(id)
      return get(`/api/transactions/source?id=${id}`, (value) => {
        const source = parseTransactionSource(value)
        if (source.transaction_id !== id) throw new ContractError()
        return source
      })
    },
    report: (month = "", all = false, pending = false) => {
      validateReportFilters(month, all, pending)
      return get(
        `/api/report?month=${encodeURIComponent(month)}&all=${Number(all)}&pending=${Number(pending)}`,
        parseReport
      )
    },
    summary: (month = "", all = false) => {
      validateReportFilters(month, all, false)
      return get(
        `/api/summary?month=${encodeURIComponent(month)}&all=${Number(all)}`,
        parseSummary
      )
    },
    userMerchants: () => get("/api/user-merchants", parseMerchants),
    previewImport: (
      source: string,
      account_id: number,
      mapping: Record<string, unknown>
    ) => {
      if (
        typeof source !== "string" ||
        new TextEncoder().encode(source).byteLength > 2_000_000 ||
        !Number.isSafeInteger(account_id) ||
        account_id < 1
      )
        throw new Error("Invalid import preview request.")
      validateImportMapping(mapping)
      return post("/api/preview", parseImportPreview, {
        source,
        account_id,
        mapping,
      })
    },
    commitImport: (token: string, selected: number[]) => {
      if (
        !token ||
        selected.length < 1 ||
        selected.length > 10_000 ||
        selected.some(
          (index) =>
            !Number.isSafeInteger(index) || index < 0 || index >= 10_000
        ) ||
        new Set(selected).size !== selected.length
      )
        throw new Error("Invalid import selection.")
      return post("/api/commit", parseImportCommit, { token, selected })
    },
    updateTransaction: (
      id: number,
      changes: ReviewFields,
      expected: ReviewFields
    ) => {
      if (!Number.isSafeInteger(id) || id < 1)
        throw new Error("Invalid transaction ID.")
      return post("/api/update", parseUpdateResult, {
        id,
        changes: validateReviewFields(changes),
        expected: validateReviewFields(expected),
      })
    },
    createMerchant: (name: string, country = "") => {
      if (
        !name.trim() ||
        name.length > 200 ||
        !["", "CA", "JP"].includes(country)
      ) {
        throw new Error("Enter a valid merchant name and country.")
      }
      return post("/api/merchants", parseUserMerchant, { name, country })
    },
    saveMerchantRule: (payload: Record<string, unknown>) =>
      post(
        "/api/merchant-rules",
        parseMerchantRuleSave,
        validateMerchantRule(payload)
      ),
    resolveMerchantRule: (
      description: string,
      account = "",
      institution = ""
    ) =>
      get(
        `/api/merchant-rules/resolve?description=${encodeURIComponent(description)}&account=${encodeURIComponent(account)}&institution=${encodeURIComponent(institution)}`,
        parseMerchantResolution
      ),
  }
}

function validateImportMapping(mapping: Record<string, unknown>): void {
  const allowed = new Set([
    "date",
    "description",
    "amount",
    "date_format",
    "expense_positive",
    "institution",
  ])
  if (Object.keys(mapping).some((key) => !allowed.has(key))) {
    throw new Error("Unexpected import mapping field.")
  }
  for (const key of [
    "date",
    "description",
    "amount",
    "date_format",
    "institution",
  ]) {
    if (key in mapping && typeof mapping[key] !== "string")
      throw new Error("Invalid import mapping.")
  }
  if (
    "expense_positive" in mapping &&
    typeof mapping.expense_positive !== "boolean"
  ) {
    throw new Error("Invalid import mapping.")
  }
  if (
    mapping.date_format !== undefined &&
    !["%Y-%m-%d", "%m/%d/%Y", "%d/%m/%Y"].includes(String(mapping.date_format))
  )
    throw new Error("Unsupported date format.")
}

function validateMerchantRule(
  payload: Record<string, unknown>
): Record<string, unknown> {
  const allowed = [
    "scope",
    "value",
    "category",
    "merchant",
    "account",
    "institution",
    "always_review",
    "remember_for_merchant",
  ]
  if (
    Object.keys(payload).some((key) => !allowed.includes(key)) ||
    !["exact_description", "merchant"].includes(String(payload.scope)) ||
    typeof payload.value !== "string" ||
    (payload.category !== undefined && typeof payload.category !== "string") ||
    (payload.account !== undefined && typeof payload.account !== "string") ||
    (payload.institution !== undefined &&
      typeof payload.institution !== "string") ||
    (payload.always_review !== undefined &&
      typeof payload.always_review !== "boolean") ||
    (payload.remember_for_merchant !== undefined &&
      typeof payload.remember_for_merchant !== "boolean")
  )
    throw new Error("Invalid merchant rule.")
  if (payload.scope === "merchant" && payload.remember_for_merchant !== true) {
    throw new Error("Explicitly confirm reusable merchant scope.")
  }
  if (payload.merchant !== undefined) {
    const merchant = object(payload.merchant)
    if (
      !["user", "public"].includes(String(merchant.source)) ||
      typeof merchant.id !== "string"
    )
      throw new Error("Invalid merchant identity.")
  }
  return payload
}

function validateReportFilters(
  month: string,
  all: boolean,
  pending: boolean
): void {
  if (
    typeof month !== "string" ||
    (month !== "" && !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)) ||
    typeof all !== "boolean" ||
    typeof pending !== "boolean"
  )
    throw new Error("Invalid report filters.")
}
