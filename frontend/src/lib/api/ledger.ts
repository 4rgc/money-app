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
  mode: "actual"
}

export type TransactionSource = {
  transaction_id: number
  import_id: number
  account: string
  source_row: number
  headers: string[]
  values: string[]
  mapping: Record<string, JsonValue> & {
    date: string
    description: string
    amount: string
    date_format: string
    expense_positive: boolean
    institution?: string
  }
}

export function parseTransactionSource(value: unknown): TransactionSource {
  const item = object(value)
  const headers = array(item.headers, text)
  const values = array(item.values, text)
  if (headers.length !== values.length) throw new ContractError()
  const mapping = jsonObject(item.mapping)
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
  return {
    id: positiveId(item.id),
    import_id: positiveId(item.import_id),
    source_row: integer(item.source_row),
    account: text(item.account),
    date: text(item.date),
    description: text(item.description),
    amount_cents: integer(item.amount_cents),
    ...transactionReviewFields(item),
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
  return {
    categories: record(item.categories, integer),
    total_cents: integer(item.total_cents),
    unreviewed_count: integer(item.unreviewed_count),
    omitted_count: integer(item.omitted_count),
    category_review_count: integer(item.category_review_count),
    unknown_import_count: integer(item.unknown_import_count),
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
} {
  const item = object(value)
  return {
    updated: positiveId(item.updated),
    review: reviewFields(item.review),
  }
}

export function parseImportPreview(value: unknown): {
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
} {
  const item = object(value)
  return {
    token: text(item.token),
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
    already_imported: bool(item.already_imported),
  }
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
