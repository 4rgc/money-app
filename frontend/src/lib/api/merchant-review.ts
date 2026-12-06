import {
  array,
  bool,
  integer,
  jsonObject,
  object,
  oneOf,
  stringId,
  text,
  type JsonValue,
} from "./contract.ts"

export type MerchantReviewInfo = {
  setup: {
    configured: boolean
    source_loaded?: boolean
    workspace_ready?: boolean
  }
  index_status: { available: boolean; [key: string]: JsonValue }
  counts?: Record<string, number>
  evidence_counts?: Record<string, number>
  country_counts?: Record<
    string,
    {
      groups: Record<string, number>
      evidence: Record<string, number>
      group_total: number
      evidence_total: number
    }
  >
  known_unlinked?: { groups: number; evidence: number }
  merchant_groups?: { id: string; display_name: string }[]
}

export function parseMerchantReviewInfo(value: unknown): MerchantReviewInfo {
  const item = object(value)
  const setup = object(item.setup)
  const index = object(item.index_status)
  if (!("configured" in setup)) throw new Error()
  const parsedSetup: MerchantReviewInfo["setup"] = {
    configured: bool(setup.configured),
  }
  if (setup.source_loaded !== undefined) {
    parsedSetup.source_loaded = bool(setup.source_loaded)
  }
  if (setup.workspace_ready !== undefined) {
    parsedSetup.workspace_ready = bool(setup.workspace_ready)
  }
  if (typeof index.available !== "boolean") throw new Error()
  const result: MerchantReviewInfo = {
    setup: parsedSetup,
    index_status: parseIndexStatus(index),
  }
  if (item.counts !== undefined) result.counts = countRecord(item.counts)
  if (item.evidence_counts !== undefined) {
    result.evidence_counts = countRecord(item.evidence_counts)
  }
  if (item.country_counts !== undefined) {
    const countries = object(item.country_counts)
    result.country_counts = Object.fromEntries(
      Object.entries(countries).map(([country, raw]) => {
        oneOf(country, ["CA", "JP"])
        const entry = object(raw)
        return [
          country,
          {
            groups: countRecord(entry.groups),
            evidence: countRecord(entry.evidence),
            group_total: integer(entry.group_total),
            evidence_total: integer(entry.evidence_total),
          },
        ]
      })
    )
  }
  if (item.known_unlinked !== undefined) {
    const known = object(item.known_unlinked)
    result.known_unlinked = {
      groups: integer(known.groups),
      evidence: integer(known.evidence),
    }
  }
  if (item.merchant_groups !== undefined) {
    result.merchant_groups = array(item.merchant_groups, (raw) => {
      const group = object(raw)
      return { id: stringId(group.id), display_name: text(group.display_name) }
    })
  }
  if (
    parsedSetup.configured &&
    (result.counts === undefined ||
      result.evidence_counts === undefined ||
      result.country_counts === undefined ||
      result.known_unlinked === undefined ||
      result.merchant_groups === undefined ||
      parsedSetup.source_loaded !== true ||
      parsedSetup.workspace_ready !== true)
  ) {
    throw new Error()
  }
  return result
}

export type MerchantReviewGroup = {
  id: string
  country: "CA" | "JP"
  description: string
  location: string
  occurrences: number
  revision: number
  status: "pending" | "confirmed" | "uncertain"
  confirmed_occurrences: number
  merchant_name: string
  merchant_group_display_name: string
  evidence: { evidence_id: string; source_file: string; source_row: string }[]
}

export function parseMerchantReviewGroups(value: unknown): {
  groups: MerchantReviewGroup[]
  total: number
  offset: number
  limit: number
} {
  const item = object(value)
  const groups = array(item.groups, (raw) => {
    const group = object(raw)
    if (typeof group.country !== "string" || typeof group.status !== "string")
      throw new Error()
    const country = oneOf(group.country, ["CA", "JP"])
    const status = oneOf(group.status, ["pending", "confirmed", "uncertain"])
    return {
      id: stringId(group.id),
      country,
      description: text(group.description),
      location: text(group.location),
      occurrences: integer(group.occurrences),
      revision: integer(group.revision),
      status,
      confirmed_occurrences: integer(group.confirmed_occurrences),
      merchant_name: text(group.merchant_name),
      merchant_group_display_name: text(group.merchant_group_display_name),
      evidence: array(group.evidence, (rawEvidence) => {
        const evidence = object(rawEvidence)
        return {
          evidence_id: text(evidence.evidence_id),
          source_file: text(evidence.source_file),
          source_row: text(evidence.source_row),
        }
      }),
    }
  })
  return {
    groups,
    total: integer(item.total),
    offset: integer(item.offset),
    limit: integer(item.limit),
  }
}

export type MerchantCandidate = {
  id: string
  canonical_name: string
  alias: string
  alias_type: string
  country: string | null
  locality: string | null
  address_freeform: string | null
  brand_id: string | null
  basic_category: string | null
  retrieval_features: Record<string, JsonValue> | null
}

export type MerchantOptions = {
  id: string
  revision: number
  candidates: MerchantCandidate[]
  snapshot: string
  index_status: { available: boolean; [key: string]: JsonValue }
  merchant_groups: { id: string; display_name: string }[]
}

export function parseMerchantOptions(value: unknown): MerchantOptions {
  const item = object(value)
  const indexStatus = object(item.index_status)
  if (typeof indexStatus.available !== "boolean") throw new Error()
  const snapshot = text(item.snapshot)
  if (!/^[a-f0-9]{64}$/.test(snapshot)) throw new Error()
  return {
    id: stringId(item.id),
    revision: integer(item.revision),
    candidates: array(item.candidates, (raw) => {
      const candidate = object(raw)
      return {
        id: text(candidate.id),
        canonical_name: text(candidate.canonical_name),
        alias: text(candidate.alias),
        alias_type: text(candidate.alias_type),
        country: nullableText(candidate.country),
        locality: nullableText(candidate.locality),
        address_freeform: nullableText(candidate.address_freeform),
        brand_id: nullableText(candidate.brand_id),
        basic_category: nullableText(candidate.basic_category),
        retrieval_features:
          candidate.retrieval_features === null
            ? null
            : jsonObject(candidate.retrieval_features),
      }
    }),
    snapshot,
    index_status: parseIndexStatus(indexStatus),
    merchant_groups: array(item.merchant_groups, (raw) => {
      const group = object(raw)
      return { id: stringId(group.id), display_name: text(group.display_name) }
    }),
  }
}

export type MerchantDecision = {
  revision: number
  status: "confirmed" | "uncertain"
  merchant_id?: string
  merchant_group_id?: string
  reason?: string
}

export function parseMerchantDecision(value: unknown): MerchantDecision {
  const item = object(value)
  const status = item.status
  if (status !== "confirmed" && status !== "uncertain") throw new Error()
  const result: MerchantDecision = {
    revision: integer(item.revision),
    status,
  }
  if (item.merchant_id !== undefined)
    result.merchant_id = text(item.merchant_id)
  if (item.merchant_group_id !== undefined) {
    result.merchant_group_id = text(item.merchant_group_id)
  }
  if (item.reason !== undefined) result.reason = text(item.reason)
  return result
}

export function validateMerchantDecision(
  value: unknown
): Record<string, unknown> {
  const item = object(value)
  const allowed = [
    "group_id",
    "expected_revision",
    "action",
    "candidate_id",
    "snapshot",
    "merchant_name",
    "merchant_group_id",
    "search",
    "acknowledge_replacement",
  ]
  if (Object.keys(item).some((key) => !allowed.includes(key))) throw new Error()
  stringId(item.group_id)
  if (integer(item.expected_revision) < 0) throw new Error()
  if (
    !["confirm_candidate", "missing_merchant", "uncertain"].includes(
      String(item.action)
    )
  ) {
    throw new Error()
  }
  if (item.candidate_id !== undefined) text(item.candidate_id)
  if (
    item.snapshot !== undefined &&
    (text(item.snapshot).length !== 64 ||
      !/^[a-f0-9]{64}$/.test(text(item.snapshot)))
  ) {
    throw new Error()
  }
  if (item.merchant_name !== undefined) {
    const name = text(item.merchant_name)
    if (name.length > 200) throw new Error()
  }
  if (item.merchant_group_id !== undefined) {
    const groupId = stringId(item.merchant_group_id)
    if (groupId.length > 128) throw new Error()
  }
  if (item.search !== undefined) {
    const search = text(item.search)
    if (search.length < 1 || search.length > 200 || !search.trim())
      throw new Error()
  }
  if (item.acknowledge_replacement !== undefined) {
    bool(item.acknowledge_replacement)
  }
  if (
    item.action === "confirm_candidate" &&
    (typeof item.candidate_id !== "string" || typeof item.snapshot !== "string")
  ) {
    throw new Error()
  }
  if (
    item.action === "missing_merchant" &&
    (typeof item.merchant_name !== "string" || !item.merchant_name.trim()) &&
    typeof item.merchant_group_id !== "string"
  ) {
    throw new Error()
  }
  return item
}

function countRecord(value: unknown): Record<string, number> {
  return Object.fromEntries(
    Object.entries(object(value)).map(([key, count]) => [key, integer(count)])
  )
}

function nullableText(value: unknown): string | null {
  return value === null ? null : text(value)
}

function parseIndexStatus(value: unknown): {
  available: boolean
  [key: string]: import("./contract.ts").JsonValue
} {
  const item = jsonObject(value)
  return { ...item, available: bool(item.available) }
}
