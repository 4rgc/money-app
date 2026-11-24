import type { CategorizationRule } from "../../lib/api/categorization.ts"

function normalized(value: string) {
  return value.normalize("NFKC").toLowerCase()
}

export function searchRules(rules: CategorizationRule[], query: string) {
  const words = normalized(query).trim().split(/\s+/).filter(Boolean)
  if (!words.length) return rules
  return rules.filter(rule => {
    const evidence = normalized([
      rule.core, rule.category, rule.account_scope, rule.institution_scope,
      rule.country_scope, rule.direction_scope, rule.source_type_scope,
      rule.active ? "active" : "paused", rule.match_scope,
      ...rule.aliases.flatMap(alias => [alias.description, alias.core]),
    ].join("\n"))
    return words.every(word => evidence.includes(word))
  })
}
