import assert from "node:assert/strict"
import { test } from "node:test"
import { createPayPalReprocessingClient, parseReprocessing } from "../src/lib/api/paypal-reprocessing-client.ts"
import { PayPalReprocessingStore } from "../src/features/review/paypal-reprocessing-store.ts"
import { payloadHash } from "../src/lib/api/planning.ts"
import { ledgerWriteBusy } from "../src/lib/state/ledger-write-lock.ts"

const group = "a".repeat(64), workspace = "fictional-workspace"
const result = () => ({ workspace_id: workspace, group_ids: [group], interpretation_version: "fictional-policy",
  processed: 1, unchanged: 0, resolved: 1, remaining: 0, created_transactions: 1 })
const preview = () => ({ ...result(), preview_token: "b".repeat(64) })
function response(value: unknown, path: string) {
  const item = Response.json(value)
  Object.defineProperty(item, "url", { value: `http://127.0.0.1${path}` })
  return item
}
function fixture() {
  let writes = 0
  let payload: Record<string, unknown> = {}
  const api = createPayPalReprocessingClient({ fetcher: async (path, options) => {
    const url = String(path)
    if (url.endsWith("/preview")) return response(preview(), url)
    if (url.includes("/operations")) return response({ status: "absent", receipt: null }, url)
    writes++; payload = JSON.parse(String(options?.body))
    throw new Error("fictional lost reply")
  } })
  const store = new PayPalReprocessingStore(api, () => workspace)
  return { api, store, writes: () => writes, submitted: () => payload }
}
test("reprocessing contracts bind exact scope/workspace/policy and validate resolution counts", async () => {
  assert.equal(parseReprocessing(result()).resolved, 1)
  for (const changes of [{ processed: 2 }, { remaining: 2 }, { resolved: 2 }, { created_transactions: -1 },
    { group_ids: [group, group] }, { group_ids: ["not-a-hash"] }]) {
    assert.throws(() => parseReprocessing({ ...result(), ...changes }))
  }
  for (const changes of [{ workspace_id: "wrong-workspace" }, { group_ids: ["c".repeat(64)] }]) {
    const api = createPayPalReprocessingClient({ fetcher: async path => response({ ...preview(), ...changes }, String(path)) })
    assert.equal((await api.preview([group], workspace)).status, "uncertain")
  }
})
test("uncertain reprocessing remains frozen across navigation-style reads and mismatched receipt recovery", async () => {
  const { store, api, writes, submitted } = fixture()
  await store.preview(group)
  store.confirm(group, true)
  await Promise.all([store.apply(group), store.apply(group)])
  assert.equal(writes(), 1)
  assert.equal(ledgerWriteBusy(), true)
  await store.preview("c".repeat(64))
  assert.equal(store.entry("c".repeat(64)).preview, null)
  const receipt = { operation_id: String(submitted().operation_id), kind: "paypal_reprocess" as const,
    payload_hash: "d".repeat(64), result: result() }
  api.operation = async () => ({ status: "ok", value: { status: "saved", receipt } })
  await store.reconcile()
  assert.equal(store.getSnapshot().write?.status, "uncertain")
  receipt.payload_hash = await payloadHash(submitted())
  await store.reconcile()
  assert.equal(store.getSnapshot().write, null)
  assert.equal(store.getSnapshot().result?.resolved, 1)
  assert.equal(writes(), 1)
  assert.equal(ledgerWriteBusy(), false)
})
test("verified absence unlocks only a fresh confirmation and never replays reprocessing", async () => {
  const { store, writes } = fixture()
  await store.preview(group); store.confirm(group, true); await store.apply(group)
  await store.reconcile()
  assert.equal(store.getSnapshot().write, null)
  assert.equal(store.entry(group).preview, null)
  await store.apply(group)
  assert.equal(writes(), 1)
})
test("canceling or replacing a preview invalidates late results; restore identity changes block old writes", async () => {
  const { api } = fixture()
  let resolve!: (result: Awaited<ReturnType<typeof api.preview>>) => void
  api.preview = () => new Promise(done => { resolve = done })
  let identity = workspace
  const store = new PayPalReprocessingStore(api, () => identity)
  const pending = store.preview(group)
  store.cancel(group)
  resolve({ status: "ok", value: preview() }); await pending
  assert.equal(store.entry(group).preview, null)
  api.preview = async () => ({ status: "ok", value: preview() })
  await store.preview(group); store.confirm(group, true)
  identity = "restored-workspace"
  await store.apply(group)
  assert.equal(store.getSnapshot().write, null)
  assert.match(store.entry(group).message, /workspace changed/i)
})
