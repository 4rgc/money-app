import {
  array,
  bool,
  integer,
  jsonObject,
  ContractError,
  object,
  optional,
  optionalText,
  oneOf,
  positiveId,
  record,
  text,
  type JsonValue,
} from "./contract.ts"

export const transactionKinds = [
  "unreviewed",
  "expense",
  "income",
  "transfer",
  "paypal_transfer",
  "investment",
  "contribution",
] as const
export type TransactionKind = (typeof transactionKinds)[number]

export type ReviewFields = {
  kind: TransactionKind
  category: string
  irregular: boolean
  group_name: string
}

export type Transaction = ReviewFields & {
  id: number
  import_id: number
  source_row: number
  account: string
  date: string
  description: string
  amount_cents: number
  transaction_type?: TransactionKind
  transfer_status?: "unpaired" | "paired" | "legacy" | null
  paypal_transfer_status?: "pending" | "matched" | null
  paired_transaction_id?: number | null
  review_version?: number
  possible_duplicate?: boolean
  classification_status?: string
  merchant_source?: string
  merchant_id?: string
  merchant_name?: string
  category_provenance?: string
}

export type Summary = {
  categories: Record<string, number>
  total_cents: number
  unreviewed_count: number
  omitted_count: number
  category_review_count: number
  unknown_import_count: number
  paypal_unresolved_count: number
  paypal_overlap_count: number
  incomplete: boolean
  mode: "actual"
}

export type TransactionSource = {
  transaction_id: number
  import_id: number
  account: string
  source_row: number
  headers: string[]
  values: string[]
  mapping: Record<string, JsonValue> & ({
    date: string
    description: string
    amount: string
    date_format: string
    expense_positive: boolean
    institution?: string
  } | { adapter: "paypal"; adapter_version: string; date_format: string; institution: string })
}

export function parseTransactionSource(value: unknown): TransactionSource {
  const item = object(value)
  const headers = array(item.headers, text)
  const values = array(item.values, text)
  if (headers.length !== values.length) throw new ContractError()
  const mapping = jsonObject(item.mapping)
  if ("adapter" in mapping) {
    if (mapping.adapter !== "paypal") throw new ContractError()
    return {
      transaction_id: positiveId(item.transaction_id), import_id: positiveId(item.import_id),
      account: text(item.account), source_row: positiveId(item.source_row), headers, values,
      mapping: { ...mapping, adapter: "paypal", adapter_version: text(mapping.adapter_version),
        date_format: text(mapping.date_format), institution: text(mapping.institution) },
    }
  }
  return {
    transaction_id: positiveId(item.transaction_id),
    import_id: positiveId(item.import_id),
    account: text(item.account),
    source_row: positiveId(item.source_row),
    headers,
    values,
    mapping: {
      ...mapping,
      date: text(mapping.date),
      description: text(mapping.description),
      amount: text(mapping.amount),
      date_format: text(mapping.date_format),
      expense_positive: bool(mapping.expense_positive),
      ...(mapping.institution === undefined
        ? {}
        : { institution: text(mapping.institution) }),
    },
  }
}

function reviewFields(value: unknown): ReviewFields {
  const item = object(value)
  return {
    kind: oneOf(item.kind, transactionKinds),
    category: text(item.category),
    irregular: bool(item.irregular),
    group_name: text(item.group_name),
  }
}

function transactionReviewFields(value: unknown): ReviewFields {
  const item = object(value)
  let irregular: boolean
  if (typeof item.irregular === "boolean") {
    irregular = item.irregular
  } else if (item.irregular === 0 || item.irregular === 1) {
    irregular = item.irregular === 1
  } else {
    throw new Error()
  }
  return {
    kind: oneOf(item.kind, transactionKinds),
    category: text(item.category),
    irregular,
    group_name: text(item.group_name),
  }
}

export function parseTransaction(value: unknown): Transaction {
  const item = object(value)
  const storedKind = oneOf(item.kind, transactionKinds)
  const newFields = ["transaction_type", "transfer_status", "paired_transaction_id", "review_version"]
  const hasNewSchema = newFields.some(key => key in item)
  if (hasNewSchema && newFields.some(key => !(key in item))) throw new ContractError()
  const transactionType = optional(item, "transaction_type", (raw) =>
    oneOf(raw, transactionKinds)
  )
  const transferStatus = optional(item, "transfer_status", (raw) =>
    raw === null ? null : oneOf(raw, ["unpaired", "paired", "legacy"] as const)
  )
  const pairedId = optional(item, "paired_transaction_id", (raw) =>
    raw === null ? null : positiveId(raw)
  )
  const reviewVersion = optional(item, "review_version", integer)
  const paypalTransferStatus = optional(item, "paypal_transfer_status", raw =>
    raw === null ? null : oneOf(raw, ["pending", "matched"] as const)
  )
  const transactionId = positiveId(item.id)
  if (hasNewSchema) {
    if (reviewVersion! < 0) throw new ContractError()
    if (transferStatus === "paired") {
      if (transactionType !== "transfer" || pairedId === null || pairedId === transactionId) throw new ContractError()
    } else if (transferStatus === "unpaired") {
      if (storedKind !== "expense" || transactionType !== "transfer" || pairedId !== null) throw new ContractError()
    } else if (transferStatus === "legacy") {
      if (storedKind !== "transfer" || transactionType !== "transfer" || pairedId !== null) throw new ContractError()
    } else if (transactionType === "paypal_transfer") {
      if (storedKind !== "expense" || transferStatus !== null || pairedId !== null) throw new ContractError()
    } else if (transactionType !== storedKind || pairedId !== null) {
      throw new ContractError()
    }
  }
  if (storedKind === "paypal_transfer") throw new ContractError()
  if (transactionType === "paypal_transfer" &&
      (paypalTransferStatus === undefined || paypalTransferStatus === null)) throw new ContractError()
  if (transactionType !== "paypal_transfer" && paypalTransferStatus != null) throw new ContractError()
  return {
    id: transactionId,
    import_id: positiveId(item.import_id),
    source_row: integer(item.source_row),
    account: text(item.account),
    date: text(item.date),
    description: text(item.description),
    amount_cents: integer(item.amount_cents),
    ...transactionReviewFields({ ...item, kind: storedKind }),
    transaction_type: transactionType ?? storedKind,
    transfer_status: transferStatus ?? null,
    paypal_transfer_status: paypalTransferStatus ?? null,
    paired_transaction_id: pairedId ?? null,
    review_version: reviewVersion ?? 0,
    ...(item.possible_duplicate === undefined
      ? {}
      : { possible_duplicate: bool(item.possible_duplicate) }),
    ...(optional(item, "classification_status", optionalText) !== undefined
      ? {
          classification_status:
            optionalText(item.classification_status) ?? undefined,
        }
      : {}),
    ...(optional(item, "merchant_source", text) !== undefined
      ? { merchant_source: text(item.merchant_source) }
      : {}),
    ...(optional(item, "merchant_id", text) !== undefined
      ? { merchant_id: text(item.merchant_id) }
      : {}),
    ...(optional(item, "merchant_name", text) !== undefined
      ? { merchant_name: text(item.merchant_name) }
      : {}),
    ...(optional(item, "category_provenance", text) !== undefined
      ? { category_provenance: text(item.category_provenance) }
      : {}),
  }
}

export function parseTransactions(value: unknown): Transaction[] {
  return array(value, parseTransaction)
}

export function parseSummary(value: unknown): Summary {
  const item = object(value)
  if (item.mode !== "actual") throw new Error()
  const paypalUnresolved = integer(item.paypal_unresolved_count)
  const paypalOverlap = integer(item.paypal_overlap_count)
  if (paypalUnresolved < 0 || paypalOverlap < 0) throw new ContractError()
  return {
    categories: record(item.categories, integer),
    total_cents: integer(item.total_cents),
    unreviewed_count: integer(item.unreviewed_count),
    omitted_count: integer(item.omitted_count),
    category_review_count: integer(item.category_review_count),
    unknown_import_count: integer(item.unknown_import_count),
    paypal_unresolved_count: paypalUnresolved,
    paypal_overlap_count: paypalOverlap,
    incomplete: bool(item.incomplete),
    mode: "actual",
  }
}

export function parseReport(value: unknown): {
  summary: Summary
  transactions: Transaction[]
} {
  const item = object(value)
  return {
    summary: parseSummary(item.summary),
    transactions: parseTransactions(item.transactions),
  }
}

export function parseUserMerchant(value: unknown): {
  source: "user"
  id: string
  name: string
  country: string
} {
  const item = object(value)
  if (item.source !== "user") throw new Error()
  const country = text(item.country)
  if (!["", "CA", "JP"].includes(country)) throw new Error()
  return {
    source: "user",
    id: text(item.id),
    name: text(item.name),
    country,
  }
}

export function parseMerchants(
  value: unknown
): ReturnType<typeof parseUserMerchant>[] {
  return array(value, parseUserMerchant)
}

export function parseUpdateResult(value: unknown): {
  updated: number
  review: ReviewFields
  transaction_type?: TransactionKind
  transfer_status?: Transaction["transfer_status"]
  paired_transaction_id?: number | null
  review_version?: number
} {
  const item = object(value)
  const parsed: ReturnType<typeof parseUpdateResult> = {
    updated: positiveId(item.updated),
    review: reviewFields(item.review),
  }
  const transferFields = ["transaction_type", "transfer_status", "paired_transaction_id", "review_version"]
  const hasExtendedFields = transferFields.some(key => key in item)
  if (hasExtendedFields && transferFields.some(key => !(key in item))) throw new ContractError()
  if (item.transaction_type !== undefined)
    parsed.transaction_type = oneOf(item.transaction_type, transactionKinds)
  if (item.transfer_status !== undefined)
    parsed.transfer_status = item.transfer_status === null ? null :
      oneOf(item.transfer_status, ["unpaired", "paired", "legacy"] as const)
  if (item.paired_transaction_id !== undefined)
    parsed.paired_transaction_id = item.paired_transaction_id === null ? null : positiveId(item.paired_transaction_id)
  if (item.review_version !== undefined) parsed.review_version = integer(item.review_version)
  if (hasExtendedFields) {
    if (parsed.review_version! < 0 || parsed.transfer_status === "unpaired" &&
        (parsed.review.kind !== "expense" || parsed.transaction_type !== "transfer" || parsed.paired_transaction_id !== null) ||
        parsed.transfer_status === "paired" &&
        (parsed.transaction_type !== "transfer" || parsed.paired_transaction_id === null || parsed.paired_transaction_id === parsed.updated) ||
        parsed.transfer_status === "legacy" &&
        (parsed.review.kind !== "transfer" || parsed.transaction_type !== "transfer" || parsed.paired_transaction_id !== null) ||
        parsed.transfer_status === null && parsed.transaction_type !== "paypal_transfer" &&
        (parsed.transaction_type !== parsed.review.kind || parsed.paired_transaction_id !== null)) throw new ContractError()
    if (parsed.transaction_type === "paypal_transfer" &&
        (parsed.review.kind !== "expense" || parsed.transfer_status !== null || parsed.paired_transaction_id !== null)) throw new ContractError()
  }
  return parsed
}

export type GenericImportPreview = {
  token: string
  rows: {
    source_row: number
    account: string
    date: string
    description: string
    amount_cents: number
    possible_duplicate: boolean
  }[]
  already_imported: boolean
  adapter: "generic"
  covers: CoveredRange
}
export type CoveredRange = { from: string; to: string }
const isoDate = /^\d{4}-\d{2}-\d{2}$/
export function validCoveredRange(range: CoveredRange): boolean {
  const valid = (day: string) => isoDate.test(day) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day)
  return valid(range.from) && valid(range.to) && range.from <= range.to
}
function parseCovers(value: unknown): CoveredRange {
  const item = object(value)
  const range = { from: text(item.from), to: text(item.to) }
  if (!validCoveredRange(range)) throw new ContractError()
  return range
}
export type ImportRange = {
  import_id: number; account_id: number | null; account: string
  covered_from: string; covered_to: string; inferred: boolean; revision: number
}
export function parseImportRanges(value: unknown): ImportRange[] {
  return array(value, (raw) => {
    const item = object(raw)
    const range = { from: text(item.covered_from), to: text(item.covered_to) }
    if (!validCoveredRange(range)) throw new ContractError()
    return {
      import_id: integer(item.import_id),
      account_id: item.account_id === null ? null : integer(item.account_id),
      account: text(item.account), covered_from: range.from, covered_to: range.to,
      inferred: bool(item.inferred), revision: positiveId(item.revision),
    }
  })
}
export type AccountClosure = { account_id: number; account: string; closed_on: string; revision: number }
const validDay = (day: string) => validCoveredRange({ from: day, to: day })
export function parseAccountClosures(value: unknown): AccountClosure[] {
  return array(value, (raw) => {
    const item = object(raw)
    const closed_on = text(item.closed_on)
    if (!validDay(closed_on)) throw new ContractError()
    return { account_id: positiveId(item.account_id), account: text(item.account), closed_on, revision: positiveId(item.revision) }
  })
}
export type TimelineSpan = { from: string; to: string }
export type AccountTimeline = {
  account_id: number; account: string; closed_on: string | null
  ranges: (TimelineSpan & { import_id: number; inferred: boolean })[]; holes: TimelineSpan[]
}
const span = (raw: unknown): TimelineSpan => {
  const item = object(raw)
  const value = { from: text(item.from), to: text(item.to) }
  if (!validCoveredRange(value)) throw new ContractError()
  return value
}
export function parseCoverageTimeline(value: unknown): AccountTimeline[] {
  return array(value, (raw) => {
    const item = object(raw)
    const closed_on = item.closed_on === null ? null : text(item.closed_on)
    if (closed_on !== null && !validDay(closed_on)) throw new ContractError()
    return {
      account_id: positiveId(item.account_id), account: text(item.account), closed_on,
      ranges: array(item.ranges, (r) => ({ ...span(r), import_id: integer(object(r).import_id), inferred: bool(object(r).inferred) })),
      holes: array(item.holes, span),
    }
  })
}
export function parseCoverageWrite(value: unknown) {
  return { revision: positiveId(object(value).revision) }
}
export type PayPalImportPreview = {
  token: string
  already_imported: boolean
  adapter: "paypal"
  adapter_version: string
  groups: PayPalPreviewGroup[]
  counts: PayPalPreviewCounts
}
export function parseImportPreview(value: unknown): GenericImportPreview | PayPalImportPreview {
  const item = object(value)
  const common = {
    token: text(item.token),
    already_imported: bool(item.already_imported),
  }
  if (item.adapter === "paypal") {
    const groups = array(item.groups, parsePayPalPreviewGroup)
    const counts = parsePayPalPreviewCounts(item.counts)
    const groupIds = new Set(groups.map(group => group.id))
    const sourceRows = groups.flatMap(group => group.source_rows)
    const unresolvedGroups = groups.filter(group => group.status === "unresolved").length
    const eventCounts = [
      counts.purchases, counts.refunds, counts.funding, counts.bookkeeping,
    ]
    if (groups.length !== counts.groups ||
        groupIds.size !== groups.length || new Set(sourceRows).size !== sourceRows.length ||
        sourceRows.length !== counts.source_rows ||
        counts.source_rows > 10_000 || counts.groups > counts.source_rows ||
        eventCounts.some(count => count > counts.source_rows) ||
        counts.unresolved > counts.groups || counts.unresolved !== unresolvedGroups)
      throw new ContractError()
    return { ...common, adapter: "paypal", adapter_version: text(item.adapter_version), groups, counts }
  }
  if (item.adapter !== undefined && item.adapter !== "generic") throw new ContractError()
  return {
    ...common,
    adapter: "generic",
    covers: parseCovers(item.covers),
    rows: array(item.rows, (raw) => {
      const row = object(raw)
      return {
        source_row: integer(row.source_row),
        account: text(row.account),
        date: text(row.date),
        description: text(row.description),
        amount_cents: integer(row.amount_cents),
        possible_duplicate: bool(row.possible_duplicate),
      }
    }),
  }
}

export type PayPalGroupKind = "purchase" | "refund" | "funding" | "bookkeeping" | "unresolved"
export type PayPalPreviewGroup = {
  id: string; date: string; time: string; timezone: string
  status: "resolved" | "unresolved"; kind: PayPalGroupKind
  amount_cents: number | null; description: string; source_rows: number[]
  reason: string | null; rows: { source_row: number; headers: string[]; values: string[] }[]
}
export type PayPalPreviewCounts = {
  source_rows: number; groups: number; purchases: number; refunds: number
  funding: number; bookkeeping: number; unresolved: number
}
function parsePayPalPreviewGroup(value: unknown): PayPalPreviewGroup {
  const item = object(value)
  const amount = item.amount_cents === null ? null : integer(item.amount_cents)
  const reason = item.reason === null ? null : text(item.reason)
  const sourceRows = array(item.source_rows, positiveId)
  const rows = array(item.rows, raw => {
    const row = object(raw)
    const headers = array(row.headers, text)
    const values = array(row.values, text)
    if (headers.length !== values.length) throw new ContractError()
    return { source_row: positiveId(row.source_row), headers, values }
  })
  if (!text(item.id) || sourceRows.length < 1 || rows.length < 1 ||
      new Set(sourceRows).size !== sourceRows.length || sourceRows.length !== rows.length ||
      rows.some(row => !sourceRows.includes(row.source_row))) throw new ContractError()
  return {
    id: text(item.id), date: text(item.date), time: text(item.time), timezone: text(item.timezone),
    status: oneOf(item.status, ["resolved", "unresolved"] as const),
    kind: oneOf(item.kind, ["purchase", "refund", "funding", "bookkeeping", "unresolved"] as const),
    amount_cents: amount, description: text(item.description), source_rows: sourceRows,
    reason, rows,
  }
}
function parsePayPalPreviewCounts(value: unknown): PayPalPreviewCounts {
  const item = object(value)
  const counts = {
    source_rows: integer(item.source_rows), groups: integer(item.groups),
    purchases: integer(item.purchases), refunds: integer(item.refunds),
    funding: integer(item.funding), bookkeeping: integer(item.bookkeeping),
    unresolved: integer(item.unresolved),
  }
  if (Object.values(counts).some(count => count < 0)) throw new ContractError()
  return counts
}

export function parseImportCommit(value: unknown): { imported: number } {
  return { imported: integer(object(value).imported) }
}

export function parseMerchantRuleSave(value: unknown): {
  saved: true
  scope: "exact_description" | "merchant"
  category: string
  always_review: boolean
} {
  const item = object(value)
  if (item.saved !== true) throw new Error()
  if (item.scope !== "exact_description" && item.scope !== "merchant")
    throw new Error()
  return {
    saved: true,
    scope: item.scope,
    category: text(item.category),
    always_review: bool(item.always_review),
  }
}

export function parseMerchantResolution(
  value: unknown
): Record<string, unknown> | null {
  if (value === null) return null
  const item = object(value)
  if (item.status !== "confirmed" && item.status !== "review") throw new Error()
  text(item.reason)
  text(item.source)
  if (item.category !== undefined && item.category !== null) text(item.category)
  if (item.merchant !== undefined && item.merchant !== null) {
    const merchant = object(item.merchant)
    if (merchant.source !== "user" && merchant.source !== "public")
      throw new Error()
    text(merchant.id)
  }
  return item
}

export function validateReviewFields(value: ReviewFields): ReviewFields {
  const parsed = reviewFields(value)
  if (
    !parsed.category.trim() ||
    parsed.category.length > 100 ||
    parsed.group_name.length > 100
  ) {
    throw new Error("Enter a category and group of at most 100 characters.")
  }
  return parsed
}
