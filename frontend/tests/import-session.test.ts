import { test } from "node:test"
import assert from "node:assert/strict"
import { ImportsSessionStore } from "../src/features/imports/session-store.ts"
import { readImportFile, verifyLedger, type Preview } from "../src/features/imports/model.ts"
import type { Transaction } from "../src/lib/api/ledger.ts"
import type { ApiResult } from "../src/lib/api/transport.ts"

const source = "Date,Description,Amount\n2026-01-01,Fictional fare,-3.25"
const row = { source_row: 2, account: "Fictional", date: "2026-01-01", description: "Fictional fare", amount_cents: -325, possible_duplicate: false }
const preview: Preview = { token: "old-token", already_imported: false, adapter: "generic", covers: { from: "2026-01-01", to: "2026-01-31" }, rows: [row, { ...row, source_row: 3 }, { ...row, source_row: 4, possible_duplicate: true }] }
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { resolve, promise }
}
function fixture() {
  const calls: { token: string; selected: number[] }[] = []
  const covers: unknown[] = []
  const api = {
    accounts: async () => ({ status: "ok" as const, value: [{ id: 1, name: "Fictional", account_type: "regular" as const }, { id: 2, name: "Changed", account_type: "regular" as const }] }),
    createAccount: async () => ({ status: "uncertain" as const, message: "unknown" }),
    accountCreation: async () => ({ status: "failed" as const, message: "offline", retryable: true }),
    importRanges: async () => ({ status: "ok" as const, value: [] }),
    coverageTimeline: async () => ({ status: "ok" as const, value: [] }),
    accountClosures: async () => ({ status: "ok" as const, value: [] }),
    editImportRange: async () => ({ status: "ok" as const, value: null }),
    closeAccount: async () => ({ status: "ok" as const, value: null }),
    importStatus: async () => ({ status: "failed" as const, message: "offline", retryable: true }),
    previewImport: async (): Promise<ApiResult<Preview>> => ({ status: "ok", value: structuredClone(preview) }),
    transactions: async (): Promise<ApiResult<Transaction[]>> => ({ status: "ok", value: [] }),
    commitImport: async (token: string, selected: number[], range?: unknown): Promise<ApiResult<{ imported: number }>> => {
      calls.push({ token, selected }); covers.push(range); return { status: "ok", value: { imported: selected.length } }
    },
  }
  const store = new ImportsSessionStore(api)
  const ready = async () => {
    await store.loadAccounts()
    store.setAccount(1)
    await store.setFile(new File([source], "fictional.csv"))
    await store.continue()
    await store.continue()
  }
  return { store, api, calls, covers, ready }
}
test("fatal UTF8, byte limit, and BOM preservation", async () => {
  await assert.rejects(readImportFile(new File([new Uint8Array([0xff])], "bad.csv")), /UTF-8/)
  await assert.rejects(readImportFile({ size: 2_000_001, arrayBuffer: async () => new ArrayBuffer(0) }), /2 MB/)
  assert.equal(await readImportFile(new File(["\ufeff" + source], "bom.tsv")), "\ufeff" + source)
})
test("same-file identical rows stay distinct, historical candidates unchecked; Back preserves selection", async () => {
  const { store, ready, calls } = fixture()
  await ready()
  assert.deepEqual(store.getSnapshot().selected, [0, 1])
  store.toggle(2); store.back(); await store.continue()
  assert.deepEqual(store.getSnapshot().selected, [0, 1, 2])
  await store.continue(); await store.commit()
  assert.deepEqual(calls, [{ token: "old-token", selected: [0, 1, 2] }])
})
test("covered range is prefilled, editable before commit and sent with the commit", async () => {
  const { store, ready, covers } = fixture()
  await ready()
  assert.deepEqual(store.covers(), { from: "2026-01-01", to: "2026-01-31" })
  store.setCovers({ to: "2026-02-05" })
  assert.deepEqual(store.covers(), { from: "2026-01-01", to: "2026-02-05" })
  await store.continue(); await store.commit()
  assert.deepEqual(covers, [{ from: "2026-01-01", to: "2026-02-05" }])
})
test("an edited range never carries over to a different preview", async () => {
  const { store, api, ready } = fixture()
  await ready()
  store.setCovers({ from: "2025-12-01" })
  api.previewImport = async () => ({ status: "ok", value: { ...structuredClone(preview), token: "new-token" } })
  store.back(); store.setMapping({ institution: "issuer" }); await store.continue()
  assert.deepEqual(store.covers(), { from: "2026-01-01", to: "2026-01-31" })
})
test("successful import returns to file setup instead of a Final check dead end", async () => {
  const { store, ready, calls } = fixture()
  await ready()
  const destination = structuredClone(store.getSnapshot().setup)
  await store.continue(); await store.commit()
  const state = store.getSnapshot()
  assert.equal(state.step, 0, "completed import must not leave only Back on Final check")
  assert.equal(state.setup.source, "")
  assert.equal(state.setup.filename, "")
  assert.equal(state.setup.accountId, destination.accountId)
  assert.deepEqual(state.setup.mapping, destination.mapping)
  assert.equal(state.preview, null)
  assert.equal(state.operation, null)
  assert.match(state.notice, /2 transactions imported/)
  await store.commit()
  assert.equal(calls.length, 1, "completion cannot replay the finalized file")
})
test("every setup edit invalidates loaded and late preview responses", async () => {
  for (const edit of [
    (store: ImportsSessionStore) => store.setAccount(2),
    (store: ImportsSessionStore) => store.setMapping({ date: "posted" }),
    (store: ImportsSessionStore) => store.setMapping({ expense_positive: true }),
    (store: ImportsSessionStore) => store.setMapping({ institution: "issuer" }),
    (store: ImportsSessionStore) => { void store.setFile(new File([source], "other.csv")) },
  ]) {
    const { store, ready, api } = fixture(); await ready(); store.back()
    const pending = deferred<ApiResult<Preview>>()
    api.previewImport = () => pending.promise
    const request = store.preview()
    edit(store)
    pending.resolve({ status: "ok", value: preview }); await request
    assert.equal(store.getSnapshot().preview, null)
    assert.deepEqual(store.getSnapshot().selected, [])
  }
})
test("account and mapping edits retain the current pending file without enabling preview early", async () => {
  const { store } = fixture()
  await store.loadAccounts()
  const pending = deferred<ArrayBuffer>()
  const file = { name: "late.csv", size: 20, arrayBuffer: () => pending.promise } as File
  const read = store.setFile(file); store.setAccount(2)
  store.setMapping({ amount: "Value" })
  await store.continue()
  assert.equal(store.getSnapshot().step, 0)
  assert.equal(store.getSnapshot().busy, "file")
  pending.resolve(new TextEncoder().encode(source).buffer); await read
  assert.equal(store.getSnapshot().setup.source, source)
  assert.equal(store.getSnapshot().setup.account, "Changed")
  assert.equal(store.getSnapshot().setup.mapping.amount, "Value")
  assert.equal(store.getSnapshot().busy, null)
})
test("a replaced file cannot restore the previous file's late contents", async () => {
  const { store } = fixture()
  const pending = deferred<ArrayBuffer>()
  const read = store.setFile({ name: "old.csv", size: 20, arrayBuffer: () => pending.promise } as File)
  await store.setFile(new File(["new fictional file"], "new.csv"))
  pending.resolve(new TextEncoder().encode(source).buffer); await read
  assert.equal(store.getSnapshot().setup.source, "new fictional file")
  assert.equal(store.getSnapshot().setup.filename, "new.csv")
})
test("row rejection preserves setup and exact replay cannot reach commit", async () => {
  const { store, api, ready, calls } = fixture()
  api.previewImport = async () => ({ status: "rejected", code: 400, message: "Row 2: invalid date or amount." })
  await ready()
  assert.equal(store.getSnapshot().setup.source, source)
  assert.match(store.getSnapshot().error, /Row 2/)
  api.previewImport = async () => ({ status: "ok", value: { ...preview, already_imported: true } })
  await store.preview(); await store.continue(); await store.commit()
  assert.equal(calls.length, 0)
})
test("synchronous double-submit lock and frozen submitted snapshot survive setup changes", async () => {
  const { store, api, ready, calls } = fixture(); await ready(); await store.continue()
  const pending = deferred<ApiResult<{ imported: number }>>()
  api.commitImport = async (token, selected) => { calls.push({ token, selected }); return pending.promise }
  const first = store.commit()
  await Promise.resolve()
  const second = store.commit()
  store.setAccount(2)
  pending.resolve({ status: "uncertain", message: "unknown" }); await Promise.all([first, second])
  assert.equal(calls.length, 1)
  assert.equal(store.getSnapshot().operation?.setup.account, "Fictional")
  assert.deepEqual(store.getSnapshot().operation?.selected, [0, 1])
  await store.commit(); assert.equal(calls.length, 1)
})
test("uncertain recovery never replays: not-finalized uses new preview and empty selection", async () => {
  const { store, api, ready, calls } = fixture(); await ready(); await store.continue()
  api.commitImport = async (token, selected) => { calls.push({ token, selected }); return { status: "uncertain", message: "unknown" } }
  await store.commit(); store.setMapping({ date: "Changed" })
  api.previewImport = async () => ({ status: "ok", value: { ...preview, token: "new-token" } })
  await store.recover()
  assert.equal(calls.length, 1)
  assert.equal(store.getSnapshot().preview?.token, "new-token")
  assert.equal(store.getSnapshot().setup.mapping.date, "Date")
  assert.deepEqual(store.getSnapshot().selected, [])
  await store.commit(); assert.equal(calls.length, 1)
})
test("finalized recovery blocks replay even when another tab chose different rows; failed verification remains locked", async () => {
  const { store, api, ready, calls } = fixture(); await ready(); await store.continue()
  api.commitImport = async (token, selected) => { calls.push({ token, selected }); return { status: "uncertain", message: "unknown" } }
  await store.commit()
  api.transactions = async () => ({ status: "failed", message: "offline", retryable: true })
  await store.recover(); assert.ok(store.getSnapshot().operation)
  await store.commit(); assert.equal(calls.length, 1)
  api.transactions = async () => ({ status: "ok", value: [] })
  api.previewImport = async () => ({ status: "ok", value: { ...preview, already_imported: true } })
  await store.recover()
  assert.equal(store.getSnapshot().operation, null)
  assert.equal(store.getSnapshot().preview, null)
  assert.match(store.getSnapshot().notice, /does not uniquely verify/)
  assert.match(store.getSnapshot().notice, /never commit it again/)
  assert.equal(store.getSnapshot().step, 0)
  assert.equal(store.getSnapshot().setup.source, "")
})
test("verification uses stable ids, source rows and a single batch, not description counts", () => {
  const saved: Transaction = { ...row, id: 12, import_id: 3, kind: "expense", category: "", irregular: false, group_name: "" }
  const op = { setup: { source, filename: "fictional", account: "Fictional", accountId: 1, mapping: { date: "Date", description: "Description", amount: "Amount", date_format: "%Y-%m-%d", expense_positive: false, institution: "" } }, preview, selected: [0, 1], before: [] }
  assert.match(verifyLedger(op, [saved, { ...saved, id: 13, source_row: 3 }]), /single matching batch/)
  assert.match(verifyLedger(op, [saved, { ...saved, id: 13, source_row: 3, import_id: 4 }]), /does not uniquely verify/)
  assert.match(verifyLedger({ ...op, before: [saved] }, [saved, { ...saved, id: 13, source_row: 3 }]), /does not uniquely verify/)
})
test("competing import rejection discards token and forces fresh duplicate review", async () => {
  const { store, api, ready } = fixture(); await ready(); await store.continue()
  api.commitImport = async () => ({ status: "rejected", code: 400,
    message: "This account changed since preview. Preview the file again to review duplicates." })
  await store.commit()
  assert.equal(store.getSnapshot().preview, null)
  assert.equal(store.getSnapshot().step, 1)
  assert.match(store.getSnapshot().error, /account changed/)
  api.previewImport = async () => ({ status: "ok", value: { ...preview, token: "fresh", rows: preview.rows.map(row => ({ ...row, possible_duplicate: true })) } })
  await store.continue()
  assert.equal(store.getSnapshot().preview?.token, "fresh")
  assert.deepEqual(store.getSnapshot().selected, [])
})

test("editing a covered range sends the loaded revision once and reloads; a conflict is shown, not replayed", async () => {
  const { store, api } = fixture()
  const range = { import_id: 3, account_id: 1, account: "Fictional", covered_from: "2026-01-01", covered_to: "2026-01-31", inferred: true, revision: 2 }
  const writes: unknown[][] = []
  api.editImportRange = async (...args: unknown[]) => { writes.push(args); return { status: "conflict" as const, message: "This range changed." } }
  await store.editRange(range, { from: "2025-12-25", to: "2026-01-31" })
  assert.deepEqual(writes.map(call => call.slice(0, 3)), [[3, { from: "2025-12-25", to: "2026-01-31" }, 2]])
  assert.equal(store.getSnapshot().coverageNotice, "This range changed.")
})

test("closing an account sends revision 0 first and shows the stored stop date after reload", async () => {
  const { store, api } = fixture()
  const writes: unknown[][] = []
  let closures: { account_id: number; account: string; closed_on: string; revision: number }[] = []
  api.accountClosures = async () => ({ status: "ok" as const, value: closures })
  api.closeAccount = async (...args: unknown[]) => {
    writes.push(args); closures = [{ account_id: 1, account: "Fictional", closed_on: "2026-10-31", revision: 1 }]
    return { status: "ok" as const, value: null }
  }
  await store.closeAccount(1, "2026-10-31")
  assert.deepEqual(writes[0].slice(0, 3), [1, "2026-10-31", 0])
  assert.equal(store.getSnapshot().closures[0].closed_on, "2026-10-31")
})

test("timeline pieces interleave ranges and holes in date order and mark inferred ranges", async () => {
  const { timelinePieces } = await import("../src/features/imports/timeline-pieces.ts")
  const pieces = timelinePieces({ account_id: 1, account: "Fictional", closed_on: null,
    holes: [{ from: "2026-09-26", to: "2026-09-30" }],
    ranges: [{ import_id: 2, from: "2026-10-01", to: "2026-10-31", inferred: false }, { import_id: 1, from: "2026-09-15", to: "2026-09-25", inferred: true }] })
  assert.deepEqual(pieces.map(p => p.kind), ["inferred", "hole", "covered"])
})
