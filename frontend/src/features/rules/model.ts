import type { CategorizationRule, Source } from "@/lib/api/categorization"
import type { createApiClient } from "@/lib/api/client"

export type Operation =
  | { action: "update_category"; category: string }
  | { action: "update_scope"; match_scope: "exact" | "branches" }
  | { action: "disable" }
  | { action: "exclude_alias"; alias_id: number }

export type Impact = {
  preview_token: string
  affected_pending: number
  affected_automatic: number
  protected_manual: number
  changed: boolean
  rule_id: number
}

export type Draft = {
  revision: number
  generation: number
  operation: Operation
  preview?: Impact
  conflict?: boolean
}

export type Workspace = {
  rules: CategorizationRule[]
  search: string
  selected: number | null
  drafts: Record<number, Draft>
}

export type Write = {
  key: string
  source: Source
  fingerprint?: string
  rule: CategorizationRule
  draft: Draft
  status: "pending" | "uncertain"
}

export type RulesState = {
  source: Source
  key: string | null
  workspaces: Record<string, Workspace>
  loading: boolean
  stale: boolean
  previewing: boolean
  message: string
  write: Write | null
  recovering: boolean
  recoveryMessage: string
}

export type RulesApi = ReturnType<typeof createApiClient>

export function operationCompatible(operation: Operation, rule: CategorizationRule) {
  return operation.action !== "exclude_alias" ||
    rule.aliases.some(alias => alias.id === operation.alias_id && alias.active === 1)
}

export function workspaceKey(source: Source, fingerprint?: string) {
  return source === "ledger" ? "ledger" : `samples:${fingerprint}`
}

export function desiredStateMatches(rule: CategorizationRule, write: Write) {
  if (rule.revision <= write.draft.revision) return false
  const operation = write.draft.operation
  switch (operation.action) {
    case "update_category": return rule.category === operation.category
    case "update_scope": return rule.match_scope === operation.match_scope
    case "disable": return rule.active === 0
    case "exclude_alias":
      return rule.aliases.some(alias => alias.id === operation.alias_id && alias.active === 0)
  }
}

export function operationDescription(operation: Operation, rule: CategorizationRule) {
  switch (operation.action) {
    case "update_category": return `Change the category to ${operation.category}.`
    case "update_scope": return operation.match_scope === "exact"
      ? "Reuse only for exact matching descriptions."
      : "Also reuse for explicit whole-token merchant branches."
    case "disable": return "Pause this rule. It will no longer categorize matching pending records."
    case "exclude_alias": return `Remove description “${rule.aliases.find(alias => alias.id === operation.alias_id)?.description ?? "Unavailable description"}” from this rule.`
  }
}
