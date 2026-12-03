import assert from "node:assert/strict"
import { test } from "node:test"
import { createReconciliationClient, parseReconciliation } from "../src/lib/api/paypal-reconciliation.ts"
import { ReconciliationStore } from "../src/features/paypal-reconciliation/store.ts"
import { payloadHash } from "../src/lib/api/planning.ts"
import { ledgerWriteBusy } from "../src/lib/state/ledger-write-lock.ts"
import { parseTransactionSource } from "../src/lib/api/ledger.ts"

const workspace = "fictional-workspace"
const bank = () => ({ id: 1, account: "Fictional bank", date: "2026-11-25",
  description: "PAYPAL * Fictional books", amount_cents: -1743, category: "Shopping",
  irregular: 0, group_name: "", manual_override: 0, review_version: 0 })
const preview = () => ({ workspace_id: workspace, policy: "fictional-policy", bank: bank(),
  merchant: { ...bank(), id: 2, account: "Fictional PayPal", category: "Uncategorized" },
  group_id: "a".repeat(64), funding_event_key: "c".repeat(64),
  merchant_after: { category: "Shopping", irregular: 0, group_name: "" },
  before_cents: 3486, after_cents: 1743, knowledge: null, bank_type_rule: null,
  include_manual: false, remember: false, preview_token: "b".repeat(64) })
test("retained PayPal source mappings validate without inventing generic import columns", () => {
  const mapping = { adapter: "paypal", adapter_version: "paypal-csv-v1",
    date_format: "%m/%d/%Y", institution: "PayPal" }
  const source = { transaction_id: 2, import_id: 2, account: "Fictional PayPal",
    source_row: 2, headers: ["Name"], values: ["Fictional books"], mapping }
  assert.deepEqual(parseTransactionSource(source).mapping, mapping)
  assert.throws(() => parseTransactionSource({ ...source, mapping: { ...mapping, adapter: "unknown" } }))
})
function response(value: unknown, path: string) {
  const result = Response.json(value)
  Object.defineProperty(result, "url", { value: `http://127.0.0.1${path}` })
  return result
}
function fixture() {
  let writes = 0, submitted: Record<string, unknown> = {}
  const api = createReconciliationClient({ fetcher: async (path, options) => {
    const url = String(path)
    if (url.includes("/operations")) return response({ status: "absent", receipt: null, workspace_id: workspace }, url)
    if (url.endsWith("/preview")) return response(preview(), url)
    if (options?.method === "GET") return response({ workspace_id: workspace, snapshot_id: "d".repeat(64),
      offset: 0, limit: 20, total: 1, items: [{ bank: bank(), reason: "", eligible: true }] }, url)
    writes++; submitted = JSON.parse(String(options?.body)); throw new Error("fictional lost reply")
  } })
  const store = new ReconciliationStore(api, () => workspace)
  return { api, store, writes: () => writes, submitted: () => submitted }
}
test("reconciliation validates signed cents, pair identity, scopes and workspace at the boundary", async () => {
  assert.equal(parseReconciliation(preview()).after_cents, 1743)
  for (const change of [{ after_cents: 0 }, { before_cents: 1743 }, { remember: true },
    { bank: { ...bank(), amount_cents: -1.5 } }, { merchant: bank() },
    { merchant_after: { category: "Dining", irregular: 0, group_name: "" } }]) {
    assert.throws(() => parseReconciliation({ ...preview(), ...change }))
  }
  const api = createReconciliationClient({ fetcher: async path => response({ ...preview(), workspace_id: "other" }, String(path)) })
  assert.equal((await api.preview(1, false, false, workspace)).status, "uncertain")
})
test("operation status from a restored workspace cannot verify even an absent old operation", async () => {
  const api = createReconciliationClient({ fetcher: async path => response({
    workspace_id: "restored-workspace", status: "absent", receipt: null,
  }, String(path)) })
  assert.equal((await api.operation("b".repeat(32), workspace)).status, "failed")
})
test("read-only domain conflict explains why future learning is blocked without enabling confirmation", async () => {
  const { store, api } = fixture()
  await store.load(); store.select(1)
  api.preview = async () => ({ status: "ok", value: {
    blocked: true, reason: "Ambiguous merchant category authority prevents safe future reuse.",
  } })
  await store.preview()
  assert.equal(store.getSnapshot().preview, null)
  assert.match(store.getSnapshot().message, /Ambiguous merchant category authority/)
})
test("uncertain correction stays globally locked, freezes scope, and needs exact receipt without replay", async () => {
  const { store, api, writes, submitted } = fixture()
  await store.load(); store.select(1); await store.preview(); store.confirm(true)
  await Promise.all([store.apply(), store.apply()])
  assert.equal(writes(), 1); assert.equal(ledgerWriteBusy(), true)
  store.options(true, true); store.select(2); store.cancel()
  assert.equal(store.getSnapshot().write?.payload.bank_id, 1)
  const receipt = { operation_id: String(submitted().operation_id), kind: "paypal_reconcile" as const,
    payload_hash: "e".repeat(64), result: parseReconciliation(preview()) }
  api.operation = async () => ({ status: "ok", value: { status: "saved", receipt } })
  await store.reconcile()
  assert.equal(store.getSnapshot().write?.status, "uncertain")
  receipt.payload_hash = await payloadHash(submitted())
  await store.reconcile()
  assert.equal(store.getSnapshot().write, null); assert.equal(ledgerWriteBusy(), false)
  assert.equal(store.getSnapshot().stale, true); assert.equal(writes(), 1)
})
test("verified absence clears preview and requires an explicit new read rather than retrying a write", async () => {
  const { store, writes } = fixture()
  await store.load(); store.select(1); await store.preview(); store.confirm(true); await store.apply()
  await store.reconcile(); await store.apply()
  assert.equal(writes(), 1); assert.equal(store.getSnapshot().preview, null)
  assert.equal(store.getSnapshot().stale, true); assert.equal(ledgerWriteBusy(), false)
})
test("changed options and canceled previews invalidate late reads; old workspace cannot confirm", async () => {
  const { api } = fixture()
  let identity = workspace
  const store = new ReconciliationStore(api, () => identity)
  await store.load(); store.select(1)
  let resolve!: (value: Awaited<ReturnType<typeof api.preview>>) => void
  api.preview = () => new Promise(done => { resolve = done })
  const pending = store.preview()
  store.options(false, true)
  resolve({ status: "ok", value: preview() }); await pending
  assert.equal(store.getSnapshot().preview, null)
  store.options(false, false)
  api.preview = async () => ({ status: "ok", value: preview() })
  await store.preview(); store.confirm(true)
  identity = "restored-workspace"; await store.apply()
  assert.equal(store.getSnapshot().write, null)
  assert.match(store.getSnapshot().message, /workspace changed/i)
})
test("failed refresh retains stale inventory and cannot re-enable a preview", async () => {
  const { store, api } = fixture()
  await store.load(); store.select(1); await store.preview()
  api.inventory = async () => ({ status: "failed", message: "fictional failure", retryable: true })
  await store.load(); await store.preview()
  assert.equal(store.getSnapshot().inventory?.items.length, 1)
  assert.equal(store.getSnapshot().stale, true)
  assert.equal(store.getSnapshot().preview, null)
})
