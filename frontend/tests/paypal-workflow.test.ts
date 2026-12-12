import assert from "node:assert/strict"
import { test } from "node:test"
import { ImportsSessionStore } from "../src/features/imports/session-store.ts"
import { paypalImportDigest } from "../src/features/imports/model.ts"
import { createApiClient } from "../src/lib/api/client.ts"
import { parseAccount, parseCreationReceipt } from "../src/lib/api/accounts.ts"
import { parseImportPreview } from "../src/lib/api/ledger.ts"
import { routeFromHash } from "../src/app/route.ts"

const source = "Date,Time,Name,Type,Status,Gross,Fee,Net\n01/02/2026,10:00,Fictional shop,Payment,Completed,-10.00,0.00,-10.00"
const group = {
  id: "fictional-group-1", date: "2026-01-02", time: "10:00", timezone: "UTC",
  status: "resolved" as const, kind: "purchase" as const, amount_cents: -1000,
  description: "Fictional shop", source_rows: [2, 3],
  reason: null,
  rows: [
    { source_row: 2, headers: ["Name", "Gross"], values: ["Fictional shop", "-10.00"] },
    { source_row: 3, headers: ["Name", "Gross"], values: ["Fictional shop", "-10.00"] },
  ],
}
const unresolved = {
  ...group, id: "fictional-group-2", status: "unresolved" as const,
  kind: "unresolved" as const, amount_cents: null, description: "Unresolved fictional entry",
  source_rows: [4], reason: "Required CAD evidence is unavailable.",
  rows: [{ source_row: 4, headers: ["Name"], values: ["Unresolved fictional entry"] }],
}
const paypalPreview = {
  token: "fictional-preview", already_imported: false, adapter: "paypal" as const,
  adapter_version: "paypal-csv-v1", groups: [group, unresolved],
  counts: { source_rows: 3, groups: 2, purchases: 1, refunds: 0, funding: 0, bookkeeping: 0, unresolved: 1 },
}

function fixture() {
  const calls: { type: string; args: unknown[] }[] = []
  let status: ApiResult<{ finalized: boolean; import_id: number | null; adapter: "generic" | "paypal" | null; group_ids: string[] }> =
    { status: "ok", value: { finalized: false, import_id: null, adapter: null, group_ids: [] } }
  let commit: ApiResult<{ imported: number }> = { status: "ok", value: { imported: 3 } }
  const accounts = [
    { id: 1, name: "Fictional chequing", account_type: "regular" as const },
    { id: 2, name: "Fictional PayPal", account_type: "paypal" as const },
  ]
  const api = {
    accounts: async () => ({ status: "ok" as const, value: accounts }),
    createAccount: async (name: string, operation: string, account_type: "regular" | "paypal") => {
      calls.push({ type: "create", args: [name, operation, account_type] })
      return { status: "ok" as const, value: { status: "created" as const, account: { id: 3, name, account_type }, operation_id: operation } }
    },
    accountCreation: async (operation: string) => ({ status: "ok" as const, value: { operation_id: operation, account: null } }),
    previewImport: async (_raw: string, account_id: number, mapping: Record<string, unknown>) => {
      calls.push({ type: "preview", args: [account_id, mapping] })
      return { status: "ok" as const, value: structuredClone(paypalPreview) }
    },
    commitImport: async (token: string, selected: number[]) => {
      calls.push({ type: "commit", args: [token, selected] })
      return commit
    },
    transactions: async () => {
      calls.push({ type: "transactions", args: [] })
      return { status: "ok" as const, value: [] }
    },
    importRanges: async () => ({ status: "ok" as const, value: [] }),
    coverageTimeline: async () => ({ status: "ok" as const, value: [] }),
    accountClosures: async () => ({ status: "ok" as const, value: [] }),
    editImportRange: async () => ({ status: "ok" as const, value: null }),
    closeAccount: async () => ({ status: "ok" as const, value: null }),
    importStatus: async (account_id: number, digest: string) => {
      calls.push({ type: "status", args: [account_id, digest] })
      return status
    },
  }
  const store = new ImportsSessionStore(api as never)
  return {
    store, api, calls,
    setStatus: (value: typeof status) => { status = value },
    setCommit: (value: typeof commit) => { commit = value },
    async preview() {
      await store.loadAccounts()
      store.setAdapter("paypal")
      store.setAccount(2)
      await store.setFile(new File([source], "fictional-paypal.csv"))
      await store.continue()
      await store.continue()
    },
  }
}

test("account and PayPal contracts validate explicit type and complete original-row groups", () => {
  assert.equal(parseAccount({ id: 1, name: "Fictional legacy" }).account_type, "regular")
  assert.equal(parseAccount({ id: 2, name: "Fictional PayPal", account_type: "paypal" }).account_type, "paypal")
  assert.equal(parseCreationReceipt({ operation_id: "a".repeat(32), account: { id: 2, name: "Fictional PayPal", account_type: "paypal" } }).account?.account_type, "paypal")
  const parsed = parseImportPreview(paypalPreview)
  assert.equal(parsed.adapter, "paypal")
  if (parsed.adapter !== "paypal") assert.fail("PayPal contract must discriminate by adapter")
  assert.deepEqual(parsed.groups[0].source_rows, [2, 3])
  assert.equal(parsed.counts.unresolved, 1)
  assert.throws(() => parseImportPreview({ ...paypalPreview, groups: [{ ...group, rows: [] }] }))
  const purchaseWithFunding = {
    ...paypalPreview,
    groups: [group],
    counts: {
      source_rows: 2, groups: 1, purchases: 1, refunds: 0,
      funding: 1, bookkeeping: 0, unresolved: 0,
    },
  }
  assert.deepEqual(parseImportPreview(purchaseWithFunding).counts, purchaseWithFunding.counts)
  assert.throws(() => parseImportPreview({
    ...purchaseWithFunding,
    counts: { ...purchaseWithFunding.counts, funding: 3 },
  }))
  assert.throws(() => parseImportPreview({
    ...purchaseWithFunding,
    counts: { ...purchaseWithFunding.counts, purchases: Number.MAX_SAFE_INTEGER + 1 },
  }))
  assert.throws(() => parseImportPreview({
    ...purchaseWithFunding,
    counts: { ...purchaseWithFunding.counts, source_rows: 10_001 },
  }))
  assert.throws(() => parseAccount({ id: 1, name: "Fictional", account_type: "other" }))
  assert.equal(routeFromHash("#review?paypal-group=fictional-group-1"), "review")
  assert.equal(routeFromHash("#overview"), "overview")
})

test("PayPal digest strips only a leading UTF-8 BOM and otherwise binds exact source text", async () => {
  assert.equal(await paypalImportDigest("Fictional PayPal", `\ufeff${source}`),
    await paypalImportDigest("Fictional PayPal", source))
  assert.notEqual(await paypalImportDigest("Fictional PayPal", source),
    await paypalImportDigest("Fictional PayPal ", source))
  assert.notEqual(await paypalImportDigest("Fictional PayPal", `${source}\n`),
    await paypalImportDigest("Fictional PayPal", source))
})

test("PayPal Imports filters account type and previews with only versioned adapter fields", async () => {
  const { store, calls, preview } = fixture()
  await store.loadAccounts()
  store.setAdapter("paypal")
  store.setAccount(1)
  assert.equal(store.getSnapshot().setup.accountId, null, "a regular account cannot become a PayPal account by selection")
  store.setAccount(2)
  await preview()
  assert.equal(store.getSnapshot().setup.account, "Fictional PayPal")
  assert.deepEqual(calls.find(call => call.type === "preview")?.args, [
    2, { adapter: "paypal", date_format: "%Y-%m-%d" },
  ])
  assert.deepEqual(store.getSnapshot().selected, [0, 1])
  store.toggle(0)
  assert.deepEqual(store.getSnapshot().selected, [0, 1], "PayPal group selections cannot be edited individually")
})

test("PayPal commit is one all-groups request and does not use transaction matching", async () => {
  const { store, calls, preview } = fixture()
  await preview()
  await store.continue()
  await store.commit()
  assert.deepEqual(calls.filter(call => call.type === "commit").map(call => call.args), [
    ["fictional-preview", [0, 1]],
  ])
  assert.equal(calls.some(call => call.type === "transactions"), false)
  assert.match(store.getSnapshot().notice, /PayPal import finalized/)
})

test("uncertain PayPal commit checks exact digest, never replays, and creates a fresh review if absent", async () => {
  const { store, calls, preview, setCommit } = fixture()
  await preview()
  await store.continue()
  setCommit({ status: "uncertain", message: "unknown" })
  await store.commit()
  const frozen = store.getSnapshot().operation
  assert.ok(frozen)
  assert.equal(frozen.digest, await paypalImportDigest("Fictional PayPal", source))
  await store.recover()
  assert.deepEqual(calls.filter(call => call.type === "status").map(call => call.args), [
    [2, await paypalImportDigest("Fictional PayPal", source)],
  ])
  assert.equal(calls.filter(call => call.type === "commit").length, 1)
  assert.equal(store.getSnapshot().operation, null)
  assert.deepEqual(store.getSnapshot().selected, [0, 1])
  assert.match(store.getSnapshot().notice, /A new preview is ready/)
})

test("PayPal recovery clears only a finalized file and preserves locked state on failed status reads", async () => {
  const finalized = fixture()
  await finalized.preview()
  await finalized.store.continue()
  finalized.setCommit({ status: "uncertain", message: "unknown" })
  await finalized.store.commit()
  finalized.setStatus({ status: "ok", value: { finalized: true, import_id: 8, adapter: "paypal", group_ids: ["fictional-group-1"] } })
  await finalized.store.recover()
  assert.equal(finalized.store.getSnapshot().setup.source, "")
  assert.match(finalized.store.getSnapshot().notice, /not which tab or selection/)

  const failed = fixture()
  await failed.preview()
  await failed.store.continue()
  failed.setCommit({ status: "uncertain", message: "unknown" })
  await failed.store.commit()
  failed.setStatus({ status: "failed", message: "offline", retryable: true })
  await failed.store.recover()
  assert.ok(failed.store.getSnapshot().operation)
  assert.match(failed.store.getSnapshot().error, /Outcome remains unresolved/)
  assert.equal(failed.calls.filter(call => call.type === "commit").length, 1)
})

test("PayPal recovery stays locked through a delayed fresh preview and rejects setup mutations", async () => {
  const { store, api, calls, preview, setCommit } = fixture()
  await preview()
  await store.continue()
  setCommit({ status: "uncertain", message: "unknown" })
  await store.commit()
  const frozen = store.getSnapshot().operation
  assert.ok(frozen)

  let previewStarted!: () => void
  const started = new Promise<void>(resolve => { previewStarted = resolve })
  let resolvePreview!: (value: Awaited<ReturnType<typeof api.previewImport>>) => void
  api.previewImport = () => {
    previewStarted()
    return new Promise(resolve => { resolvePreview = resolve })
  }
  const recovery = store.recover()
  await started

  const before = store.getSnapshot()
  assert.equal(before.busy, "recovery")
  assert.equal(before.operation, frozen)
  assert.equal(store.getSnapshot().setup.adapter, "paypal")
  store.setAdapter("generic")
  store.setAccount(1)
  store.setMapping({ date_format: "%d/%m/%Y" })
  await store.setFile(new File(["replacement"], "replacement.csv"))
  store.setAccountName("Fictional duplicate")
  await store.createAccount()
  store.back()
  assert.equal(store.getSnapshot().setup.adapter, "paypal")
  assert.equal(store.getSnapshot().setup.accountId, 2)
  assert.equal(store.getSnapshot().setup.source, source)
  assert.equal(store.getSnapshot().operation, frozen)
  assert.equal(store.getSnapshot().step, before.step)
  assert.equal(calls.filter(call => call.type === "create").length, 0)
  assert.equal(calls.filter(call => call.type === "commit").length, 1)

  resolvePreview({ status: "ok", value: structuredClone(paypalPreview) })
  await recovery
  assert.equal(store.getSnapshot().busy, null)
  assert.equal(store.getSnapshot().operation, null)
  assert.deepEqual(store.getSnapshot().selected, [0, 1])
  await store.continue()
  await store.commit()
  assert.equal(calls.filter(call => call.type === "commit").length, 2, "only a later explicit commit can submit the new token")
})

test("PayPal recovery remains locked when the status claims the wrong format or fresh preview is mismatched", async () => {
  const wrongStatus = fixture()
  await wrongStatus.preview()
  await wrongStatus.store.continue()
  wrongStatus.setCommit({ status: "uncertain", message: "unknown" })
  await wrongStatus.store.commit()
  wrongStatus.setStatus({ status: "ok", value: { finalized: false, import_id: null, adapter: "generic", group_ids: [] } })
  await wrongStatus.store.recover()
  assert.ok(wrongStatus.store.getSnapshot().operation)
  assert.match(wrongStatus.store.getSnapshot().error, /Outcome remains unresolved/)

  const mismatchedPreview = fixture()
  await mismatchedPreview.preview()
  await mismatchedPreview.store.continue()
  mismatchedPreview.setCommit({ status: "uncertain", message: "unknown" })
  await mismatchedPreview.store.commit()
  mismatchedPreview.api.previewImport = async () => ({
    status: "ok", value: { token: "wrong-format", already_imported: false, adapter: "generic", rows: [], covers: { from: "2026-01-01", to: "2026-01-31" } },
  })
  await mismatchedPreview.store.recover()
  assert.equal(mismatchedPreview.store.getSnapshot().busy, null)
  assert.ok(mismatchedPreview.store.getSnapshot().operation)
  assert.match(mismatchedPreview.store.getSnapshot().error, /Imports stay locked/)
  assert.equal(mismatchedPreview.calls.filter(call => call.type === "commit").length, 1)
})

test("PayPal status and retained-group API validate identity and use read-only local routes", async () => {
  const calls: string[] = []
  let response: unknown
  const client = createApiClient({ fetcher: async input => {
    calls.push(String(input))
    const result = new Response(JSON.stringify(response), { headers: { "Content-Type": "application/json" } })
    Object.defineProperty(result, "url", { value: `http://127.0.0.1${String(input)}` })
    return result
  } })
  response = { finalized: false, import_id: null, adapter: null, group_ids: [] }
  assert.equal((await client.importStatus(2, "a".repeat(64))).status, "ok")
  assert.match(calls.at(-1)!, /^\/api\/imports\/status\?account_id=2&digest=/)
  assert.throws(() => client.importStatus(0, "bad"))
  response = { problems: [{
    id: "group with space", revision: 3, reason: "Missing CAD evidence", summary: "Needs review",
    account: "Fictional PayPal", date: "2026-01-02", source_rows: [4],
  }] }
  const problems = await client.paypalProblems()
  assert.equal(problems.status, "ok")
  response = {
    id: "group with space", revision: 3, status: "unresolved", kind: "unresolved",
    reason: "Missing CAD evidence", summary: "Needs review", account: "Fictional PayPal",
    date: "2026-01-02", time: "", timezone: "", amount_cents: null, transaction_ids: [],
    source_rows: [4], rows: [
      { import_id: 8, source_row: 4, headers: ["Name"], values: ["Fictional"] },
      { import_id: 9, source_row: 4, headers: ["Name"], values: ["Fictional"] },
    ],
    funding_status: "pending", matched_transaction_ids: [31],
    funding: [
      {
        event_key: "fictional-funding-matched", date: "2026-01-02", amount_cents: -5000,
        settlement_eligible: true, status: "matched", matched_transaction_id: 31,
        matched_account: "Fictional chequing", matched_date: "2026-01-03",
        matched_amount_cents: 5000, day_distance: 1,
      },
      {
        event_key: "fictional-funding-pending", date: "2026-01-04", amount_cents: -1200,
        settlement_eligible: false, status: "pending", matched_transaction_id: null,
        matched_account: null, matched_date: null, matched_amount_cents: null, day_distance: null,
      },
    ],
  }
  const detail = await client.paypalGroup("group with space")
  assert.equal(detail.status, "ok")
  if (detail.status === "ok") {
    assert.equal(detail.value.funding_status, "pending")
    assert.deepEqual(detail.value.matched_transaction_ids, [31])
    assert.equal(detail.value.funding[0]?.matched_account, "Fictional chequing")
    assert.equal(detail.value.rows.length, 2, "same source row retained from separate imports keeps import provenance")
  }
  assert.match(calls.at(-1)!, /id=group%20with%20space/)
  response = {
    id: "group with space", revision: 3, status: "unresolved", kind: "unresolved",
    reason: "Missing CAD evidence", summary: "Needs review", account: "Fictional PayPal",
    date: "2026-01-02", time: "", timezone: "", amount_cents: null, transaction_ids: [],
    source_rows: [4], rows: [{ import_id: 8, source_row: 4, headers: ["Name"], values: ["Fictional"] }],
    funding_status: "matched", matched_transaction_ids: [],
    funding: [{
      event_key: "fictional-invalid-match", date: "2026-01-02", amount_cents: -5000,
      settlement_eligible: true, status: "matched", matched_transaction_id: null,
      matched_account: null, matched_date: null, matched_amount_cents: null, day_distance: null,
    }],
  }
  assert.notEqual((await client.paypalGroup("group with space")).status, "ok")
})
