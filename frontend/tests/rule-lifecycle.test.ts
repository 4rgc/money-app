import assert from "node:assert/strict"
import { test } from "node:test"
import { createRuleLifecycleClient } from "../src/lib/api/rule-lifecycle-client.ts"
import { parseRuleTransactions, type RuleScope } from "../src/lib/api/rule-lifecycle.ts"
import { payloadHash } from "../src/lib/api/planning.ts"
import { RuleLifecycleStore } from "../src/features/rules/lifecycle-store.ts"
import { ledgerWriteBusy } from "../src/lib/state/ledger-write-lock.ts"

const scope: RuleScope = { rule_kind: "category", source: "ledger", rule_id: 7, revision: 2 }
function page() {
  return { ...scope, source_hash: null, view: "applied", snapshot_id: "a".repeat(64), offset: 0, limit: 20, total: 1,
    counts: { applied: 1, matching: 1, protected: 0, eligible: 0 }, preview_impacts: { pending: 0, derived: 1, protected: 0 },
    items: [{ record_kind: "transaction", transaction_id: 11, evidence_id: null, date: "2026-03-01", account: "Fictional card",
      description: "Fictional market", amount_cents: -1317, category: "Groceries", transaction_type: "expense", review_version: 3,
      applied: true, matches: true, protected: false, eligible: false, reason: "Current decision records this rule." }] }
}
function response(value: unknown, path: string) {
  const result = new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } })
  Object.defineProperty(result, "url", { value: `http://127.0.0.1${path}` })
  return result
}
test("rule inspection validates exact source/rule/view/page identity and signed cents", async () => {
  assert.equal(parseRuleTransactions(page()).items[0].amount_cents, -1317)
  assert.throws(() => parseRuleTransactions({ ...page(), items: [{ ...page().items[0], amount_cents: 1.1 }] }))
  assert.throws(() => parseRuleTransactions({ ...page(), total: 0 }))
  assert.throws(() => parseRuleTransactions({ ...page(), items: [{ ...page().items[0], applied: false }] }))
  for (const changed of [{ rule_id: 8 }, { revision: 3 }, { source: "samples", source_hash: "f".repeat(64) },
    { view: "matches" }, { offset: 20 }, { limit: 100 }]) {
    const api = createRuleLifecycleClient({ fetcher: async path => response({ ...page(), ...changed }, String(path)) })
    assert.equal((await api.transactions(scope, "applied", 0)).status, "failed")
  }
})
test("prepared evidence cannot masquerade as a ledger purchase", () => {
  const evidence = { ...page(), source: "samples", source_hash: "b".repeat(64), items: [{
    ...page().items[0], record_kind: "sample_evidence", transaction_id: null, evidence_id: "fictional-evidence",
    date: null, account: null, amount_cents: null, transaction_type: null, review_version: null,
  }] }
  assert.equal(parseRuleTransactions(evidence).items[0].record_kind, "sample_evidence")
  assert.throws(() => parseRuleTransactions({ ...evidence, items: [{ ...evidence.items[0], amount_cents: 0 }] }))
  assert.throws(() => parseRuleTransactions({ ...page(), items: evidence.items }))
})
test("deletion accepts only the exact operation, payload hash and next-revision result", async () => {
  const payload = { source: "ledger", rule_id: 7, revision: 2, action: "delete", preview_token: "fictional-token", operation_id: "c".repeat(32) } as const
  const result = { rule_id: 7, revision: 3, action: "delete", source: "ledger", active: 0, deleted: true }
  const receipt = { operation_id: payload.operation_id, kind: "category_rule_delete", payload_hash: await payloadHash(payload), result }
  const good = createRuleLifecycleClient({ fetcher: async path => response({ ...result, receipt }, String(path)) })
  assert.equal((await good.remove(scope, payload)).status, "ok")
  for (const changed of [{ operation_id: "d".repeat(32) }, { kind: "type_rule_delete" }, { payload_hash: "e".repeat(64) },
    { result: { ...result, rule_id: 8 } }, { result: { ...result, revision: 2 } }, { result: { ...result, deleted: false } }]) {
    const api = createRuleLifecycleClient({ fetcher: async path => response({ ...result, receipt: { ...receipt, ...changed } }, String(path)) })
    assert.equal((await api.remove(scope, payload)).status, "uncertain")
  }
})

function fixture() {
  let calls = 0
  let lastPayload: Record<string, unknown> = {}
  const fetcher: typeof fetch = async (path, options) => {
    if (options?.body) lastPayload = JSON.parse(String(options.body))
    const url = String(path)
    if (url.includes("/transactions")) return response(page(), url)
    if (url.endsWith("/preview")) return response({ rule_id: 7, preview_token: "fictional-preview", changed: false,
      affected_pending: 0, affected_automatic: 1, protected_manual: 0 }, url)
    if (url.endsWith("/update")) { calls++; throw new Error("lost acknowledgment") }
    return response({ status: "absent", receipt: null }, url)
  }
  const api = createRuleLifecycleClient({ fetcher })
  return { api, store: new RuleLifecycleStore(api), calls: () => calls, submitted: () => lastPayload }
}
test("canceling deletion writes nothing; pending and uncertain writes survive context changes and block reactivation", async () => {
  const { store, calls } = fixture()
  await store.preview(scope)
  store.cancel(scope)
  await store.remove(scope)
  assert.equal(calls(), 0)
  await store.preview(scope)
  store.confirm(scope, true)
  const first = store.remove(scope)
  await store.remove(scope)
  await first
  assert.equal(calls(), 1)
  assert.equal(store.getSnapshot().write?.status, "uncertain")
  assert.equal(ledgerWriteBusy(), true)
  await store.preview({ ...scope, rule_id: 8 })
  assert.equal(store.entry({ ...scope, rule_id: 8 }).preview, null)
  await store.reconcile()
  assert.equal(store.getSnapshot().write, null)
  assert.equal(ledgerWriteBusy(), false)
  assert.equal(store.entry(scope).preview, null)
  await store.remove(scope)
  assert.equal(calls(), 1)
})
test("exact receipt recovery rejects wrong hash or rule and never uses rule absence as acknowledgment", async () => {
  const { store, api, calls, submitted } = fixture()
  await store.preview(scope); store.confirm(scope, true); await store.remove(scope)
  const payload = submitted()
  const receipt = { operation_id: String(payload.operation_id), kind: "category_rule_delete" as const,
    payload_hash: "f".repeat(64), result: { rule_id: 7, revision: 3, source: "ledger" as const, deleted: true as const } }
  api.operation = async () => ({ status: "ok", value: { status: "saved", receipt } })
  await store.reconcile()
  assert.equal(store.getSnapshot().write?.status, "uncertain")
  receipt.payload_hash = await payloadHash(payload)
  await store.reconcile()
  assert.equal(store.getSnapshot().write, null)
  assert.equal(store.getSnapshot().saved?.rule_id, 7)
  assert.equal(calls(), 1)
})
test("late inspection and preview responses cannot replace newer requests or a canceled deletion", async () => {
  const { api, store } = fixture()
  let resolve!: (result: Awaited<ReturnType<typeof api.transactions>>) => void
  api.transactions = () => new Promise(done => { resolve = done })
  const loading = store.load(scope, "applied")
  api.transactions = async () => ({ status: "failed", retryable: true, message: "newer read failed" })
  await store.load(scope, "applied")
  resolve({ status: "ok", value: parseRuleTransactions(page()) }); await loading
  assert.equal(store.entry(scope).page, null)
  assert.match(store.entry(scope).message, /newer read failed/)
  let resolvePreview!: (result: Awaited<ReturnType<typeof api.preview>>) => void
  api.preview = () => new Promise(done => { resolvePreview = done })
  const previewing = store.preview(scope)
  store.cancel(scope)
  resolvePreview({ status: "ok", value: { preview_token: "old", impacts: { pending: 0, derived: 1, protected: 0 } } })
  await previewing
  assert.equal(store.entry(scope).preview, null)
})

test("unsafe inspection scopes and page parameters are rejected before transport", () => {
  let calls = 0
  const api = createRuleLifecycleClient({ fetcher: async () => { calls++; throw new Error() } })
  assert.throws(() => api.transactions(scope, "applied", -1))
  assert.throws(() => api.transactions(scope, "applied", 1.5))
  assert.throws(() => api.transactions(scope, "applied", 0, "not-a-snapshot"))
  assert.throws(() => api.transactions({ ...scope, source: "samples" }, "applied", 0))
  assert.throws(() => api.transactions({ ...scope, rule_kind: "type", source: "samples", source_hash: "a".repeat(64) }, "applied", 0))
  assert.equal(calls, 0)
})

test("type deletion validates its own preview and receipt family and submits once", async () => {
  const typeScope: RuleScope = { ...scope, rule_kind: "type" }
  let writes = 0
  const api = createRuleLifecycleClient({ fetcher: async (path, options) => {
    const url = String(path)
    if (url.endsWith("/preview")) return response({ rule_id: 7, revision: 2, action: "delete",
      preview_token: "fictional-type", impacts: { pending: 1, derived: 2, protected: 3 } }, url)
    assert.equal(url, "/api/transaction-type-rules/update")
    const payload = JSON.parse(String(options?.body))
    assert.equal("source" in payload, false)
    writes++
    const result = { rule_id: 7, revision: 3, action: "delete", active: 0, deleted: true }
    return response({ ...result, receipt: { operation_id: payload.operation_id, kind: "type_rule_delete",
      payload_hash: await payloadHash(payload), result } }, url)
  } })
  const store = new RuleLifecycleStore(api)
  await store.preview(typeScope)
  store.confirm(typeScope, true)
  await Promise.all([store.remove(typeScope), store.remove(typeScope)])
  assert.equal(writes, 1)
  assert.equal(store.getSnapshot().saved?.rule_kind, "type")
  assert.equal(store.getSnapshot().write, null)
  assert.equal(ledgerWriteBusy(), false)
})
