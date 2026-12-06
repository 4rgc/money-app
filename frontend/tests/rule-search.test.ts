import assert from "node:assert/strict"
import { test } from "node:test"
import type { CategorizationRule } from "../src/lib/api/categorization.ts"
import { searchRules } from "../src/features/rules/search.ts"

const first: CategorizationRule = {
  id: 1, source: "ledger", source_hash: "", core: "Fictional Café",
  account_scope: "Fictional Card", institution_scope: "Example Bank", country_scope: "JP",
  direction_scope: "outflow", source_type_scope: "", category: "Dining", revision: 1,
  active: 1, matching_version: "test", match_scope: "exact",
  aliases: [{ id: 1, description: "ＦＩＣＴＩＯＮＡＬ カフェ 東京", core: "fictional カフェ", active: 1 }],
}
const second: CategorizationRule = {
  ...first, id: 2, core: "Fictional Cinema", category: "Entertainment",
  account_scope: "Fictional Savings", active: 0, match_scope: "branches", aliases: [],
}
const rules = [first, second]

test("empty search returns all saved rules without changing order or records", () => {
  assert.equal(searchRules(rules, " \n "), rules)
  const before = structuredClone(rules)
  assert.deepEqual(searchRules(rules, "cinema"), [second])
  assert.deepEqual(rules, before)
})
test("search matches names, original aliases, category and account with case/width normalization", () => {
  for (const query of ["CAFÉ", "fictional 東京", "ｄｉｎｉｎｇ", "CARD", "カフェ"])
    assert.deepEqual(searchRules(rules, query), [first], query)
})
test("every search word must match, including across saved fields", () => {
  assert.deepEqual(searchRules(rules, "  dining \n card "), [first])
  assert.deepEqual(searchRules(rules, "dining savings"), [])
  assert.deepEqual(searchRules(rules, "unmatched"), [])
  assert.deepEqual(searchRules(rules, "<script>"), [])
})
test("paused and excluded evidence remain searchable without granting any rule authority", () => {
  const excluded = { ...first, aliases: [{ ...first.aliases[0], active: 0 as const }] }
  assert.deepEqual(searchRules([excluded, second], "東京"), [excluded])
  assert.deepEqual(searchRules(rules, "paused branches"), [second])
  assert.deepEqual(searchRules(rules, "bank JP active exact"), [first])
})
