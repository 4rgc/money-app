import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { test } from "node:test"
import {
  parseApprovalResult,
  parseCategorizationInfo,
  parseGroupPage,
  parseJob,
  parseRuleChange,
  parseRules,
  parseStartedJob,
} from "../src/lib/api/categorization.ts"
import {
  parseImportCommit,
  parseImportPreview,
  parseMerchants,
  parseMerchantResolution,
  parseMerchantRuleSave,
  parseReport,
  parseSummary,
  parseTransactions,
  parseUpdateResult,
} from "../src/lib/api/ledger.ts"
import {
  parseMerchantDecision,
  parseMerchantOptions,
  parseMerchantReviewGroups,
  parseMerchantReviewInfo,
} from "../src/lib/api/merchant-review.ts"

const fixtures = JSON.parse(
  execFileSync("python3", ["tests/support/python_contract_fixtures.py"], {
    cwd: new URL("..", import.meta.url),
    encoding: "utf8",
  })
) as {
  ledger: Record<string, unknown>
  categorization: Record<string, unknown>
  merchant_review: Record<string, unknown>
}

test("Python fictional Ledger responses satisfy public frontend contracts", () => {
  const ledger = fixtures.ledger
  const transactions = parseTransactions(ledger.transactions)
  assert.equal(transactions.length, 2)
  assert.equal(typeof transactions[0]?.irregular, "boolean")
  const rawRegularity = (ledger.transactions as Record<string, unknown>[])[0]?.irregular
  assert.equal(typeof rawRegularity === "boolean" || rawRegularity === 0 || rawRegularity === 1, true)
  assert.equal(parseReport(ledger.report).transactions.length, 2)
  assert.equal(parseSummary(ledger.summary).mode, "actual")
  assert.equal(parseUpdateResult(ledger.update).review.category, "Other")
  const preview = parseImportPreview(ledger.preview)
  assert.equal(preview.rows.length, 2)
  const paypalPreview = parseImportPreview(ledger.paypal_preview)
  assert.equal(paypalPreview.adapter, "paypal")
  if (paypalPreview.adapter === "paypal") {
    assert.equal(paypalPreview.groups.length, 1)
    assert.equal(paypalPreview.groups[0]?.kind, "purchase")
    assert.deepEqual(paypalPreview.counts, {
      source_rows: 2, groups: 1, purchases: 1, refunds: 0,
      funding: 1, bookkeeping: 0, unresolved: 0,
    })
  }
  assert.deepEqual(parseImportCommit(ledger.commit), { imported: 2 })
  assert.equal(parseMerchants(ledger.user_merchants).length, 1)
  assert.equal(parseMerchantRuleSave(ledger.merchant_rule).saved, true)
  assert.notEqual(
    parseMerchantResolution(ledger.merchant_resolution),
    undefined
  )
})

test("Python fictional categorization responses satisfy all JSON parsers", () => {
  const category = fixtures.categorization
  const info = parseCategorizationInfo(category.info)
  assert.equal(info.sources.samples.source_hash, category.sample_hash)
  const groups = parseGroupPage(category.ledger_groups)
  assert.ok(groups.groups.length > 0)
  assert.ok(groups.groups.some((group) => group.proposed_category === null))
  assert.ok(groups.groups.some((group) => group.kind === "income"))
  assert.ok(parseGroupPage(category.sample_groups).groups.length > 0)
  assert.equal(parseApprovalResult(category.approval).approved, 1)
  assert.ok(parseRules(category.rules).rules.length > 0)
  assert.equal(parseRuleChange(category.rule_preview).rule_id, 1)
  assert.equal(parseRuleChange(category.rule_update).changed, true)
  assert.equal(parseJob(category.job).status, "complete")
  assert.equal(parseStartedJob(category.started).status, "running")
})

test("Python fictional merchant-review responses cover configuration and candidate shapes", () => {
  const merchant = fixtures.merchant_review
  const configured = parseMerchantReviewInfo(merchant.info)
  assert.equal(configured.setup.configured, true)
  assert.equal(configured.index_status.available, true)
  const unconfigured = parseMerchantReviewInfo(merchant.unconfigured)
  assert.equal(unconfigured.setup.configured, false)
  const groups = parseMerchantReviewGroups(merchant.groups)
  assert.equal(groups.groups.length, 1)
  assert.equal(groups.groups[0]?.status, "pending")
  const options = parseMerchantOptions(merchant.options)
  assert.equal(options.candidates.length, 1)
  assert.equal(options.candidates[0]?.retrieval_features?.exact, true)
  assert.equal(parseMerchantDecision(merchant.decision).status, "confirmed")
  const missingIndex = parseMerchantReviewInfo(merchant.missing_index_info)
  assert.equal(missingIndex.setup.configured, true)
  assert.equal(missingIndex.index_status.available, false)
  assert.equal(
    parseMerchantOptions(merchant.missing_index_options).candidates.length,
    0
  )
  assert.match(String(merchant.export), /^evidence_id,country,description/)
})
