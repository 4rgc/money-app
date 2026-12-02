import {
  array,
  bool,
  ContractError,
  finiteNumber,
  integer,
  jsonObject,
  type JsonValue,
  nullable,
  object,
  oneOf,
  positiveId,
  record,
  stringId,
  text,
} from "./contract.ts"

export type Source = "ledger" | "samples"
export const canonicalCategories = [
  "Dining",
  "Home",
  "Health",
  "Entertainment",
  "Groceries",
  "Transportation",
  "Shopping",
  "Utilities",
  "Other",
] as const
const transactionKinds = [
  "unreviewed",
  "expense",
  "income",
  "transfer",
  "paypal_transfer",
  "investment",
  "contribution",
] as const
export type TransactionKind = (typeof transactionKinds)[number]
export type TransactionTypeRuleKind = TransactionKind
export type TransactionTypeRule = {
  id: number
  description: string
  account_scope: string
  institution_scope: string
  source_type_scope: string
  country_scope: string
  direction_scope: string
  kind: TransactionTypeRuleKind
  active: 0 | 1
  revision: number
  match_scope: "exact" | "branches"
}
export type TypeRulePreview = {
  rule_id: number
  revision: number
  action: "update_type" | "disable"
  kind?: TransactionTypeRuleKind
  preview_token: string
  impacts: { pending: number; derived: number; protected: number }
}
export type TypeRuleUpdate = {
  rule_id: number
  revision: number
  action: "update_type" | "disable"
  kind?: TransactionTypeRuleKind
  active: 0 | 1
}
export type CategorySourceInfo = {
  rows: number
  eligible: number
  proposed: number
  exceptions: number
  accepted: number
  source_hash?: string | null
}

export type CategorizationJob = {
  id: string
  source: Source
  status: "running" | "complete" | "failed" | "stopped"
  total: number
  completed?: number
  proposed?: number
  exceptions?: number
  error?: string
}

export type StartedCategorizationJob = {
  id: string
  status: "running"
  total: number
}

function activeFlag(value: unknown): 0 | 1 {
  const parsed = integer(value)
  if (parsed !== 0 && parsed !== 1) throw new Error()
  return parsed
}

export type CategorizationRule = {
  id: number
  source: Source
  source_hash: string
  core: string
  account_scope: string
  institution_scope: string
  country_scope: string
  direction_scope: string
  source_type_scope: string
  category: string
  revision: number
  active: number
  matching_version: string
  match_scope: "exact" | "branches"
  aliases: { id: number; description: string; core: string; active: 0 | 1 }[]
}

function source(value: unknown): Source {
  return oneOf(value, ["ledger", "samples"])
}

export function parseCategorizationInfo(value: unknown): {
  categories: string[]
  sources: Record<Source, CategorySourceInfo>
  model: string
  active_job: CategorizationJob | null
  versions: Record<string, string>
} {
  const item = object(value)
  const sources = object(item.sources)
  const parseInfo = (raw: unknown, isSamples: boolean): CategorySourceInfo => {
    const info = object(raw)
    const parsed: CategorySourceInfo = {
      rows: integer(info.rows),
      eligible: integer(info.eligible),
      proposed: integer(info.proposed),
      exceptions: integer(info.exceptions),
      accepted: integer(info.accepted),
    }
    if (isSamples) {
      const fingerprint = info.source_hash
      if (
        !("source_hash" in info) ||
        (fingerprint !== null &&
          (typeof fingerprint !== "string" ||
            !/^[a-f0-9]{64}$/.test(fingerprint)))
      ) {
        throw new ContractError()
      }
      parsed.source_hash = fingerprint === null ? null : fingerprint
    }
    return parsed
  }
  return {
    categories: array(item.categories, (category) =>
      oneOf(category, canonicalCategories)
    ),
    sources: {
      ledger: parseInfo(sources.ledger, false),
      samples: parseInfo(sources.samples, true),
    },
    model: text(item.model),
    active_job: nullable(item.active_job, parseActiveJob),
    versions: record(item.versions, text),
  }
}

export type CategorizationGroup = {
  id: string
  revision: number
  description: string
  location: string
  country: string | null
  occurrences: number
  kind: string | null
  proposed_kind: string | null
  proposed_category: string | null
  category_scores: Record<string, number> | null
  reason: string | null
  status: string
  provenance: Record<string, JsonValue>
  merchant_match: MerchantMatch | null
  variants: {
    description: string
    location: string
    country: string | null
    occurrences: number
  }[]
}

export type MerchantMatch = {
  status: "confirmed" | "proposed" | "ambiguous"
  method: string
  reason: string
  core: string
  version: string
  candidate_core?: string
  score?: number
  name?: string | null
  rule_id?: number | null
  merchant_id?: string | null
  match_scope?: "exact" | "branches"
  places_evidence?: Record<string, JsonValue>
}

function parseMerchantMatch(value: unknown): MerchantMatch {
  const item = object(value)
  const status = oneOf(item.status, ["confirmed", "proposed", "ambiguous"])
  const match: MerchantMatch = {
    status,
    method: text(item.method),
    reason: text(item.reason),
    core: text(item.core),
    version: text(item.version),
  }
  if (item.candidate_core !== undefined)
    match.candidate_core = text(item.candidate_core)
  if (item.score !== undefined) match.score = finiteNumber(item.score)
  if (item.name !== undefined) match.name = nullable(item.name, text)
  if (item.rule_id !== undefined)
    match.rule_id = nullable(item.rule_id, positiveId)
  if (item.merchant_id !== undefined)
    match.merchant_id = nullable(item.merchant_id, text)
  if (item.match_scope !== undefined) {
    if (item.match_scope !== "exact" && item.match_scope !== "branches")
      throw new Error()
    match.match_scope = item.match_scope
  }
  if (item.places_evidence !== undefined) {
    match.places_evidence = jsonObject(item.places_evidence)
  }
  return match
}

function parseGroup(value: unknown): CategorizationGroup {
  const item = object(value)
  return {
    id: stringId(item.id),
    revision: positiveId(item.revision),
    description: text(item.description),
    location: text(item.location),
    country: nullable(item.country, (country) => oneOf(country, ["CA", "JP"])),
    occurrences: positiveId(item.occurrences),
    kind: nullable(item.kind, (kind) => oneOf(kind, transactionKinds)),
    proposed_kind: nullable(item.proposed_kind, (kind) =>
      oneOf(kind, transactionKinds)
    ),
    proposed_category: nullable(item.proposed_category, (category) =>
      oneOf(category, canonicalCategories)
    ),
    category_scores: nullable(item.category_scores, (value) => {
      const scores = record(value, finiteNumber)
      if (
        Object.keys(scores).some(
          (category) =>
            category !== "insufficient" &&
            !canonicalCategories.some((valid) => valid === category)
        )
      )
        throw new Error()
      return scores
    }),
    reason: nullable(item.reason, text),
    status: oneOf(item.status, ["proposed", "approved", "skipped", "stale"]),
    provenance: jsonObject(item.provenance),
    merchant_match: nullable(item.merchant_match, parseMerchantMatch),
    variants: array(item.variants, (raw) => {
      const variant = object(raw)
      return {
        description: text(variant.description),
        location: text(variant.location),
        country: nullable(variant.country, (country) =>
          oneOf(country, ["CA", "JP"])
        ),
        occurrences: integer(variant.occurrences),
      }
    }),
  }
}

export function parseGroupPage(value: unknown): {
  groups: CategorizationGroup[]
  total: number
  counts: CategorySourceInfo
} {
  const item = object(value)
  const counts = object(item.counts)
  return {
    groups: array(item.groups, parseGroup),
    total: integer(item.total),
    counts: {
      rows: integer(counts.rows),
      eligible: integer(counts.eligible),
      proposed: integer(counts.proposed),
      exceptions: integer(counts.exceptions),
      accepted: integer(counts.accepted),
    },
  }
}

export function validateApprovalRequest(
  value: unknown
): Record<string, unknown> {
  const item = object(value)
  const allowedRequestFields = [
    "source",
    "selections",
    "remember_exact",
    "learn",
    "match_scope",
    "exclude_groups",
  ]
  if (Object.keys(item).some((key) => !allowedRequestFields.includes(key))) {
    throw new Error()
  }
  const sourceValue = source(item.source ?? "ledger")
  if (
    !Array.isArray(item.selections) ||
    item.selections.length < 1 ||
    item.selections.length > 100
  )
    throw new Error()
  const seen = new Set<string>()
  const selections = item.selections.map((selection) => {
    const row = object(selection)
    if (
      Object.keys(row).some(
        (key) => !["group_id", "revision", "kind", "category"].includes(key)
      )
    )
      throw new Error()
    const groupId = stringId(row.group_id)
    const revision = integer(row.revision)
    if (groupId.length > 200 || seen.has(groupId) || revision < 1)
      throw new Error()
    seen.add(groupId)
    const parsed: Record<string, unknown> = { group_id: groupId, revision }
    if (
      row.kind !== undefined &&
      !transactionKinds.some((kind) => kind === row.kind)
    )
      throw new Error()
    if (
      row.category !== undefined &&
      row.category !== null &&
      !canonicalCategories.some((category) => category === row.category)
    )
      throw new Error()
    if (row.kind !== undefined) parsed.kind = row.kind
    if (row.category !== undefined) {
      if (row.category !== null && typeof row.category !== "string")
        throw new Error()
      parsed.category = row.category
    }
    return parsed
  })
  if (sourceValue === "samples" && selections.some((row) => "kind" in row)) {
    throw new Error()
  }
  const output: Record<string, unknown> = {
    source: sourceValue,
    selections,
    remember_exact: bool(item.remember_exact ?? false),
    learn: bool(item.learn ?? false),
    match_scope: item.match_scope ?? "exact",
    exclude_groups: item.exclude_groups ?? [],
  }
  if (output.match_scope !== "exact" && output.match_scope !== "branches")
    throw new Error()
  if (sourceValue === "samples" && output.remember_exact) throw new Error()
  if (
    !Array.isArray(output.exclude_groups) ||
    output.exclude_groups.length > 1000
  )
    throw new Error()
  const excluded = new Set<string>()
  output.exclude_groups = output.exclude_groups.map((raw) => {
    const row = object(raw)
    const id = stringId(row.group_id)
    const revision = integer(row.revision)
    if (id.length > 200 || revision < 1 || excluded.has(id) || seen.has(id)) {
      throw new Error()
    }
    excluded.add(id)
    return { group_id: id, revision }
  })
  return output
}

export function parseApprovalResult(value: unknown): {
  approved: number
  groups: number[]
  confirmed_group_ids: string[]
  auto_applied: number
  auto_applied_group_ids: string[]
  remaining_pending: number
  transfer_pairings?: { transaction_id: number; paired_transaction_id: number }[]
} {
  const item = object(value)
  const result: ReturnType<typeof parseApprovalResult> = {
    approved: integer(item.approved),
    groups: array(item.groups, positiveId),
    confirmed_group_ids: array(item.confirmed_group_ids, stringId),
    auto_applied: integer(item.auto_applied),
    auto_applied_group_ids: array(item.auto_applied_group_ids, stringId),
    remaining_pending: integer(item.remaining_pending),
  }
  if (item.transfer_pairings !== undefined) {
    result.transfer_pairings = array(item.transfer_pairings, raw => {
      const pair = object(raw)
      const transaction_id = positiveId(pair.transaction_id)
      const paired_transaction_id = positiveId(pair.paired_transaction_id)
      if (transaction_id === paired_transaction_id) throw new ContractError()
      return { transaction_id, paired_transaction_id }
    })
    const legs = result.transfer_pairings.flatMap(pair => [pair.transaction_id, pair.paired_transaction_id])
    if (new Set(legs).size !== legs.length) throw new ContractError()
  }
  return result
}

export function parseRules(value: unknown): {
  rules: CategorizationRule[]
} {
  return {
    rules: array(object(value).rules, (raw) => {
      const rule = object(raw)
      if (rule.match_scope !== "exact" && rule.match_scope !== "branches") {
        throw new Error()
      }
      const aliases = array(rule.aliases, (aliasRaw) => {
        const alias = object(aliasRaw)
        return {
          id: positiveId(alias.id),
          description: text(alias.description),
          core: text(alias.core),
          active: activeFlag(alias.active),
        }
      })
      return {
        id: positiveId(rule.id),
        source: source(rule.source),
        source_hash: text(rule.source_hash),
        core: text(rule.core),
        account_scope: text(rule.account_scope),
        institution_scope: text(rule.institution_scope),
        country_scope: text(rule.country_scope),
        direction_scope: text(rule.direction_scope),
        source_type_scope: text(rule.source_type_scope),
        category: oneOf(rule.category, canonicalCategories),
        revision: positiveId(rule.revision),
        active: activeFlag(rule.active),
        matching_version: text(rule.matching_version),
        match_scope: rule.match_scope,
        aliases,
      }
    }),
  }
}

export function parseRuleChange(value: unknown): {
  preview_token: string
  affected_pending: number
  affected_automatic: number
  protected_manual: number
  changed: boolean
  rule_id: number
} {
  const item = object(value)
  return {
    preview_token: text(item.preview_token),
    affected_pending: integer(item.affected_pending),
    affected_automatic: integer(item.affected_automatic),
    protected_manual: integer(item.protected_manual),
    changed: bool(item.changed),
    rule_id: positiveId(item.rule_id),
  }
}

export function parseJob(value: unknown): CategorizationJob {
  return parseActiveJob(value)
}

export function parseStartedJob(value: unknown): StartedCategorizationJob {
  const item = object(value)
  if (item.status !== "running") throw new Error()
  return {
    id: stringId(item.id),
    status: "running",
    total: integer(item.total),
  }
}

function parseActiveJob(value: unknown): CategorizationJob {
  const item = object(value)
  const status = oneOf(item.status, [
    "running",
    "complete",
    "failed",
    "stopped",
  ])
  const job: CategorizationJob = {
    id: stringId(item.id),
    source: source(item.source),
    status,
    total: integer(item.total),
  }
  if (item.completed !== undefined) job.completed = integer(item.completed)
  if (item.proposed !== undefined) job.proposed = integer(item.proposed)
  if (item.exceptions !== undefined) job.exceptions = integer(item.exceptions)
  if (item.error !== undefined) job.error = text(item.error)
  return job
}
