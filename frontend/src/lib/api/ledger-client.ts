import {
  parseImportCommit,
  parseImportPreview,
  parseAccountClosures,
  parseImportRanges,
  parseCoverageTimeline,
  parseCoverageWrite,
  validCoveredRange,
  type CoveredRange,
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
import { array, bool, ContractError, integer, object, oneOf, positiveId, text } from "./contract.ts"
import { operationId, parseAccounts, parseCreation, parseCreationReceipt, type Account } from "./accounts.ts"

type Requests = {
  get: <T>(path: string, parse: (value: unknown) => T) => Promise<ApiResult<T>>
  post: <T>(
    path: string,
    parse: (value: unknown) => T,
    body: Record<string, unknown>
  ) => Promise<ApiResult<T>>
}

const checkRevision = (expected: number) => (value: unknown) => {
  const result = parseCoverageWrite(value)
  if (result.revision !== expected + 1) throw new ContractError()
  return result
}

export function createLedgerClient({ get, post }: Requests) {
  return {
    accounts: () => get("/api/accounts", parseAccounts),
    createAccount: (name: string, operation_id: string, account_type: Account["account_type"] = "regular") => {
      operationId(operation_id)
      if (typeof name !== "string" || !name.trim() || name !== name.trim() || name.length > 100)
        throw new Error("Enter an account name of at most 100 characters.")
      return post("/api/accounts", value => {
        const result = parseCreation(value)
        if (result.account.name !== name ||
            (result.status === "created" &&
             (result.account.account_type !== account_type || result.operation_id !== operation_id)))
          throw new ContractError()
        return result
      }, { name, operation_id, ...(account_type === "paypal" ? { account_type } : {}) })
    },
    accountCreation: (operation_id: string) => {
      operationId(operation_id)
      return get(`/api/accounts/creation?operation_id=${operation_id}`, value => {
        const result = parseCreationReceipt(value)
        if (result.operation_id !== operation_id) throw new ContractError()
        return result
      })
    },
    paypalProblems: () => get("/api/paypal/problems", parsePayPalProblems),
    paypalGroup: (id: string) => {
      if (typeof id !== "string" || !id) throw new Error("Invalid PayPal group ID.")
      return get(`/api/paypal/groups?id=${encodeURIComponent(id)}`, value => {
        const group = parsePayPalGroup(value)
        if (group.id !== id) throw new ContractError()
        return group
      })
    },
    importStatus: (account_id: number, digest: string) => {
      if (!Number.isSafeInteger(account_id) || account_id < 1 || !/^[a-f0-9]{64}$/.test(digest))
        throw new Error("Invalid import status request.")
      return get(`/api/imports/status?account_id=${account_id}&digest=${encodeURIComponent(digest)}`, parseImportStatus)
    },
    transactions: () => get("/api/transactions", parseTransactions),
    transfers: () => get("/api/transfers", (value) => {
      const rows = parseTransactions(value)
      const ids = new Set<number>()
      if (rows.some(row => row.transfer_status !== "unpaired" ||
          row.transaction_type !== "transfer" || ids.has(row.id) || !ids.add(row.id))) {
        throw new ContractError()
      }
      return rows
    }),
    transactionSource: (id: number) => {
      positiveId(id)
      return get(`/api/transactions/source?id=${id}`, (value) => {
        const source = parseTransactionSource(value)
        if (source.transaction_id !== id) throw new ContractError()
        return source
      })
    },
    importSource: (import_id: number, source_row: number) => {
      positiveId(import_id); positiveId(source_row)
      return get(`/api/imports/source?import_id=${import_id}&source_row=${source_row}`, (value) => {
        // Same fields as a transaction's source row, for a row with no transaction record.
        const { transaction_id: _unused, ...source } = parseTransactionSource({ ...object(value), transaction_id: 1 })
        void _unused
        if (source.import_id !== import_id || source.source_row !== source_row) throw new ContractError()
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
    importRanges: () => get("/api/imports/ranges", parseImportRanges),
    coverageTimeline: () => get("/api/coverage/timeline", parseCoverageTimeline),
    accountClosures: () => get("/api/accounts/closures", parseAccountClosures),
    editImportRange: (import_id: number, covers: CoveredRange, expected_revision: number, operation_id: string) => {
      operationId(operation_id)
      if (!validCoveredRange(covers)) throw new Error("Invalid covered range edit.")
      return post("/api/imports/range", checkRevision(expected_revision),
        { import_id, covers, expected_revision, operation_id })
    },
    closeAccount: (account_id: number, closed_on: string, expected_revision: number, operation_id: string) => {
      operationId(operation_id)
      if (!validCoveredRange({ from: closed_on, to: closed_on })) throw new Error("Invalid account closure.")
      return post("/api/accounts/close", checkRevision(expected_revision),
        { account_id, closed_on, expected_revision, operation_id })
    },
    commitImport: (token: string, selected: number[], covers?: CoveredRange) => {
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
      if (covers && !validCoveredRange(covers)) throw new Error("Invalid covered range.")
      return post("/api/commit", parseImportCommit, covers ? { token, selected, covers } : { token, selected })
    },
    updateTransaction: (
      id: number,
      changes: ReviewFields,
      expected: ReviewFields,
      expectedReviewVersion?: number,
    ) => {
      if (!Number.isSafeInteger(id) || id < 1)
        throw new Error("Invalid transaction ID.")
      return post("/api/update", parseUpdateResult, {
        id,
        changes: validateReviewFields(changes),
        expected: validateReviewFields(expected),
        ...(expectedReviewVersion === undefined ? {} : { expected_review_version: expectedReviewVersion }),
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

function parseImportStatus(value: unknown) {
  const item = object(value)
  const groupIds = array(item.group_ids, value => {
    const id = text(value)
    if (!id) throw new ContractError()
    return id
  })
  if (new Set(groupIds).size !== groupIds.length || typeof item.finalized !== "boolean") throw new ContractError()
  const importId = item.import_id === null ? null : positiveId(item.import_id)
  const adapter = item.adapter === null ? null : oneOf(item.adapter, ["generic", "paypal"] as const)
  if (item.finalized !== Boolean(importId) || item.finalized !== Boolean(adapter) ||
      (!item.finalized && groupIds.length > 0) || (adapter !== "paypal" && groupIds.length > 0))
    throw new ContractError()
  return { finalized: item.finalized, import_id: importId, adapter, group_ids: groupIds }
}

export type PayPalProblem = {
  id: string; revision: number; reason: string; summary: string; account: string; date: string; source_rows: number[]
  problem_kind?: PayPalProblemKind
  condition: "cad_value_unavailable" | "processing_problem"
}
const paypalProblemKinds = ["unsupported_lifecycle", "conflicting_relationships", "missing_cad_evidence", "unclassified"] as const
export type PayPalProblemKind = typeof paypalProblemKinds[number]
export type PayPalGroupDetail = {
  id: string; revision: number; status: "resolved" | "unresolved"
  kind: "purchase" | "refund" | "funding" | "bookkeeping" | "unresolved"
  reason: string | null; summary: string; account: string; date: string; time: string; timezone: string
  amount_cents: number | null; transaction_ids: number[]; source_rows: number[]
  funding_status: "none" | "matched" | "pending" | "unresolved"
  matched_transaction_ids: number[]
  funding: PayPalFundingEvent[]
  rows: { import_id: number; source_row: number; headers: string[]; values: string[] }[]
  interpretation_version?: string
  problem_kind?: PayPalProblemKind | null
}
export type PayPalFundingEvent = {
  event_key: string; date: string; amount_cents: number | null
  settlement_eligible: boolean; status: "matched" | "pending" | "unresolved"
  matched_transaction_id: number | null; matched_account: string | null
  matched_date: string | null; matched_amount_cents: number | null
  day_distance: number | null
}
function parsePayPalProblems(value: unknown) {
  const item = object(value)
  const problems = array(item.problems, raw => {
    const problem = object(raw)
    const parsed = {
      id: text(problem.id), revision: integer(problem.revision), reason: text(problem.reason),
      summary: text(problem.summary), account: text(problem.account), date: text(problem.date),
      source_rows: array(problem.source_rows, positiveId),
      problem_kind: problem.problem_kind === undefined ? "unclassified" as const : oneOf(problem.problem_kind, paypalProblemKinds),
      condition: problem.condition === undefined ? "processing_problem" as const : oneOf(problem.condition, ["cad_value_unavailable", "processing_problem"] as const),
    }
    if (!parsed.id || parsed.revision < 0 || !parsed.source_rows.length) throw new ContractError()
    return parsed
  })
  if (new Set(problems.map(problem => problem.id)).size !== problems.length) throw new ContractError()
  return { problems }
}

function parsePayPalGroup(value: unknown): PayPalGroupDetail {
  const item = object(value)
  const rows = array(item.rows, raw => {
    const row = object(raw)
    const headers = array(row.headers, text)
    const values = array(row.values, text)
    if (headers.length !== values.length) throw new ContractError()
    return { import_id: positiveId(row.import_id), source_row: positiveId(row.source_row), headers, values }
  })
  const sourceRows = array(item.source_rows, positiveId)
  const funding = array(item.funding, parsePayPalFunding)
  const matchedTransactionIds = array(item.matched_transaction_ids, positiveId)
  const fundingStatus = oneOf(item.funding_status, ["none", "matched", "pending", "unresolved"] as const)
  const eventMatchedIds = funding.flatMap(event => event.matched_transaction_id === null ? [] : [event.matched_transaction_id])
  const expectedFundingStatus = funding.length === 0 ? "none"
    : funding.some(event => event.status === "unresolved") ? "unresolved"
      : funding.every(event => event.status === "matched") ? "matched" : "pending"
  const rowSourceSet = new Set(rows.map(row => row.source_row))
  if (!text(item.id) || integer(item.revision) < 0 || sourceRows.length < 1 ||
      new Set(sourceRows).size !== sourceRows.length || rowSourceSet.size !== sourceRows.length ||
      rows.some(row => !sourceRows.includes(row.source_row)) ||
      fundingStatus !== expectedFundingStatus ||
      new Set(matchedTransactionIds).size !== matchedTransactionIds.length ||
      new Set(eventMatchedIds).size !== eventMatchedIds.length ||
      matchedTransactionIds.length !== eventMatchedIds.length ||
      matchedTransactionIds.some(id => !eventMatchedIds.includes(id))) throw new ContractError()
  return {
    id: text(item.id), revision: integer(item.revision),
    interpretation_version: item.interpretation_version === undefined ? undefined : text(item.interpretation_version),
    problem_kind: item.problem_kind === undefined || item.problem_kind === null ? null : oneOf(item.problem_kind, paypalProblemKinds),
    status: oneOf(item.status, ["resolved", "unresolved"] as const),
    kind: oneOf(item.kind, ["purchase", "refund", "funding", "bookkeeping", "unresolved"] as const),
    reason: item.reason === null ? null : text(item.reason), summary: text(item.summary),
    account: text(item.account), date: text(item.date), time: text(item.time), timezone: text(item.timezone),
    amount_cents: item.amount_cents === null ? null : integer(item.amount_cents),
    transaction_ids: array(item.transaction_ids, positiveId), source_rows: sourceRows, rows,
    funding_status: fundingStatus, matched_transaction_ids: matchedTransactionIds, funding,
  }
}

function parsePayPalFunding(value: unknown): PayPalFundingEvent {
  const item = object(value)
  const nullableInteger = (raw: unknown) => raw === null ? null : integer(raw)
  const nullablePositiveId = (raw: unknown) => raw === null ? null : positiveId(raw)
  const nullableText = (raw: unknown) => raw === null ? null : text(raw)
  const event: PayPalFundingEvent = {
    event_key: text(item.event_key), date: text(item.date),
    amount_cents: nullableInteger(item.amount_cents),
    settlement_eligible: bool(item.settlement_eligible),
    status: oneOf(item.status, ["matched", "pending", "unresolved"] as const),
    matched_transaction_id: nullablePositiveId(item.matched_transaction_id),
    matched_account: nullableText(item.matched_account),
    matched_date: nullableText(item.matched_date),
    matched_amount_cents: nullableInteger(item.matched_amount_cents),
    day_distance: nullableInteger(item.day_distance),
  }
  const evidence = [
    event.matched_transaction_id, event.matched_account, event.matched_date,
    event.matched_amount_cents, event.day_distance,
  ]
  if (!event.event_key || (event.status === "matched"
    ? evidence.some(value => value === null)
    : evidence.some(value => value !== null)) ||
    (event.day_distance !== null && (event.day_distance < 0 || event.day_distance > 7)))
    throw new ContractError()
  return event
}

function validateImportMapping(mapping: Record<string, unknown>): void {
  const allowed = new Set([
    "adapter",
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
  if (mapping.adapter !== undefined && mapping.adapter !== "paypal")
    throw new Error("Unsupported import adapter.")
  if (mapping.adapter === "paypal" && Object.keys(mapping).some(key => !["adapter", "date_format"].includes(key)))
    throw new Error("PayPal mapping only accepts its adapter and date format.")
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
