import assert from "node:assert/strict"
import { test } from "node:test"
import { createApiClient } from "../src/lib/api/client.ts"
import { parseAccount, parseAccounts, parseCreation, parseCreationReceipt } from "../src/lib/api/accounts.ts"
import { ImportsSessionStore } from "../src/features/imports/session-store.ts"
import type { ApiResult } from "../src/lib/api/transport.ts"
import type { Account } from "../src/lib/api/accounts.ts"

const first = { id: 1, name: "Fictional checking", account_type: "regular" as const }
const second = { id: 2, name: "Fictional savings", account_type: "regular" as const }
const created = { id: 3, name: "Fictional new", account_type: "regular" as const }
type Creation = ReturnType<typeof parseCreation>
type Receipt = ReturnType<typeof parseCreationReceipt>
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
function fixture() {
  const writes: { name: string; operation_id: string }[] = []
  const reads: string[] = []
  const api = {
    accounts: async (): Promise<ApiResult<Account[]>> => ({ status: "ok", value: [first, second] }),
    createAccount: async (name: string, operation_id: string): Promise<ApiResult<Creation>> => {
      writes.push({ name, operation_id })
      return { status: "ok", value: { status: "created", account: { ...created, name }, operation_id } }
    },
    accountCreation: async (operation_id: string): Promise<ApiResult<Receipt>> => {
      reads.push(operation_id)
      return { status: "ok", value: { operation_id, account: created } }
    },
    previewImport: async () => ({ status: "ok" as const, value: { token: "fictional", rows: [], already_imported: false, adapter: "generic" as const, covers: { from: "2026-01-01", to: "2026-01-31" } } }),
    commitImport: async () => ({ status: "ok" as const, value: { imported: 0 } }),
    transactions: async () => ({ status: "ok" as const, value: [] }),
  }
  const store = new ImportsSessionStore(api)
  const begin = () => { store.showNewAccount(); store.setAccountName("  Fictional new  ") }
  return { store, api, writes, reads, begin }
}

test("account contracts reject unsafe IDs, duplicate identities and malformed receipts", () => {
  for (const id of [0, -1, 1.2, "1", Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => parseAccount({ ...first, id }))
  assert.throws(() => parseAccounts({ accounts: [first, first] }))
  assert.throws(() => parseAccounts({ accounts: [first, { ...first, id: 2 }] }))
  assert.throws(() => parseCreation({ status: "exists", account: first, operation_id: "a".repeat(32) }))
  assert.throws(() => parseCreation({ status: "created", account: first, operation_id: null }))
  assert.throws(() => parseCreationReceipt({ operation_id: "A".repeat(32), account: null }))
  assert.deepEqual(parseCreationReceipt({ operation_id: "a".repeat(32), account: null }).account, null)
})

test("account client binds exact operation/name, uses stable preview IDs and never retries writes", async () => {
  const calls: { path: string; body: Record<string, unknown> }[] = []
  let response: unknown = { accounts: [first] }
  const client = createApiClient({ fetcher: async (input, init) => {
    calls.push({ path: String(input), body: JSON.parse(String(init?.body ?? "{}")) })
    const result = new Response(JSON.stringify(response), { headers: { "Content-Type": "application/json" } })
    Object.defineProperty(result, "url", { value: `http://127.0.0.1${String(input)}` })
    return result
  } })
  assert.equal((await client.accounts()).status, "ok")
  const token = "a".repeat(32)
  response = { status: "created", account: first, operation_id: "b".repeat(32) }
  assert.equal((await client.createAccount(first.name, token)).status, "uncertain")
  response = { status: "created", account: second, operation_id: token }
  assert.equal((await client.createAccount(first.name, token)).status, "uncertain")
  response = { status: "exists", account: first, operation_id: null }
  assert.equal((await client.createAccount(first.name, token)).status, "ok")
  response = { operation_id: "b".repeat(32), account: first }
  assert.equal((await client.accountCreation(token)).status, "failed")
  response = { token: "preview", rows: [], already_imported: false, adapter: "generic", covers: { from: "2026-01-01", to: "2026-01-31" } }
  await client.previewImport("fictional", 1, {})
  assert.deepEqual(calls.at(-1)?.body, { source: "fictional", account_id: 1, mapping: {} })
  const count = calls.length
  for (const id of [0, 1.5, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => client.previewImport("fictional", id, {}))
  assert.throws(() => client.createAccount("", token))
  assert.throws(() => client.createAccount(first.name, "invalid"))
  assert.equal(calls.length, count)
})

test("loading, empty, failed and retry are distinct and retain file/mapping/selection", async () => {
  const { store, api } = fixture()
  assert.equal(store.getSnapshot().accountList, "idle")
  const pending = deferred<ApiResult<Account[]>>()
  api.accounts = () => pending.promise
  const load = store.loadAccounts()
  assert.equal(store.getSnapshot().accountList, "loading")
  pending.resolve({ status: "ok", value: [] }); await load
  assert.equal(store.getSnapshot().accountList, "ready")
  assert.equal(store.getSnapshot().setup.accountId, null)
  api.accounts = async () => ({ status: "ok", value: [first] })
  await store.loadAccounts(); store.setAccount(first.id)
  await store.setFile(new File(["fictional"], "fictional.csv"))
  store.setMapping({ amount: "Value" })
  const setup = store.getSnapshot().setup
  api.accounts = async () => ({ status: "failed", message: "offline", retryable: true })
  await store.loadAccounts()
  assert.equal(store.getSnapshot().accountList, "error")
  assert.deepEqual(store.getSnapshot().setup, setup)
  api.accounts = async () => ({ status: "ok", value: [first, second] })
  await store.loadAccounts()
  assert.equal(store.getSnapshot().accountList, "ready")
  assert.deepEqual(store.getSnapshot().setup, setup)
})

test("creation saves/selects independently of file and invalidates a loaded preview", async () => {
  const { store, writes, begin } = fixture()
  await store.loadAccounts(); store.setAccount(1)
  await store.setFile(new File(["fictional"], "fictional.csv"))
  store.setMapping({ amount: "Value" })
  await store.continue(); await store.continue()
  assert.ok(store.getSnapshot().preview)
  begin(); await store.createAccount()
  assert.equal(writes.length, 1)
  assert.match(writes[0].operation_id, /^[a-f0-9]{32}$/)
  assert.equal(writes[0].name, created.name)
  assert.equal(store.getSnapshot().setup.accountId, created.id)
  assert.equal(store.getSnapshot().setup.mapping.amount, "Value")
  assert.equal(store.getSnapshot().setup.source, "fictional")
  assert.equal(store.getSnapshot().preview, null)
  await store.setFile()
  assert.ok(store.getSnapshot().accounts.some(account => account.id === created.id))
})

test("pending creation serializes activation, freezes name/token and cannot replace newer destination", async () => {
  const { store, api, writes, begin } = fixture()
  await store.loadAccounts(); store.setAccount(1); begin()
  const pending = deferred<ApiResult<Creation>>()
  api.createAccount = async (name, operation_id) => { writes.push({ name, operation_id }); return pending.promise }
  const save = store.createAccount()
  store.setAccountName("Changed name"); await store.createAccount()
  const frozen = structuredClone(store.getSnapshot().creation)
  await store.loadAccounts()
  assert.deepEqual(store.getSnapshot().creation, frozen)
  store.setAccount(2)
  pending.resolve({ status: "ok", value: { status: "created", account: created, operation_id: frozen!.operation_id } })
  await save
  assert.equal(writes.length, 1)
  assert.equal(store.getSnapshot().setup.accountId, 2)
  assert.equal(store.getSnapshot().creation, null)
})

test("duplicate names offer explicit selection, never acknowledge or automatically change destination", async () => {
  const { store, api, begin } = fixture()
  await store.loadAccounts(); store.setAccount(2); begin()
  api.createAccount = async () => ({ status: "ok", value: { status: "exists", account: created, operation_id: null } })
  await store.createAccount()
  assert.equal(store.getSnapshot().setup.accountId, 2)
  assert.equal(store.getSnapshot().existingAccount?.id, created.id)
  store.selectExistingAccount()
  assert.equal(store.getSnapshot().setup.accountId, created.id)
})

test("lost creation reply remains locked across route-style loads and failed/mismatched/name-only reads", async () => {
  const { store, api, writes, begin } = fixture()
  begin()
  api.createAccount = async (name, operation_id) => {
    writes.push({ name, operation_id }); throw new Error("lost reply")
  }
  await store.createAccount()
  const operation = structuredClone(store.getSnapshot().creation)!
  await store.loadAccounts(); store.back()
  store.setAccountName("Changed"); await store.createAccount(); await store.retryAccountCreation()
  assert.equal(writes.length, 1)
  assert.equal(store.getSnapshot().accountName, created.name)
  for (const result of [
    { status: "failed" as const, message: "offline", retryable: true },
    { status: "ok" as const, value: { operation_id: "b".repeat(32), account: created } },
    { status: "ok" as const, value: { operation_id: operation.operation_id, account: first } },
  ]) {
    api.accountCreation = async () => result
    await store.recoverAccountCreation()
    assert.equal(store.getSnapshot().creation?.phase, "uncertain")
    await store.createAccount()
    assert.equal(writes.length, 1)
  }
  api.accountCreation = async id => ({ status: "ok", value: { operation_id: id, account: created } })
  await store.recoverAccountCreation()
  assert.equal(store.getSnapshot().creation, null)
  assert.equal(store.getSnapshot().setup.accountId, created.id)
  assert.equal(writes.length, 1)
})

test("confirmed absence permits only explicit retry with the original name/token", async () => {
  const { store, api, writes, begin } = fixture()
  begin()
  api.createAccount = async (name, operation_id) => { writes.push({ name, operation_id }); return { status: "uncertain", message: "unknown" } }
  await store.createAccount()
  api.accountCreation = async operation_id => ({ status: "ok", value: { operation_id, account: null } })
  await store.recoverAccountCreation()
  assert.equal(store.getSnapshot().creation?.phase, "absent")
  assert.equal(writes.length, 1)
  store.setAccountName("Changed"); await store.createAccount()
  assert.equal(writes.length, 1)
  await store.retryAccountCreation()
  assert.equal(writes.length, 2)
  assert.deepEqual(writes[0], writes[1])
})

test("late account lists neither overwrite newer lists nor drop newly created accounts", async () => {
  const { store, api, begin } = fixture()
  const old = deferred<ApiResult<Account[]>>()
  api.accounts = () => old.promise
  const request = store.loadAccounts()
  api.accounts = async () => ({ status: "ok", value: [second] })
  await store.loadAccounts(); store.setAccount(2)
  old.resolve({ status: "ok", value: [first] }); await request
  assert.deepEqual(store.getSnapshot().accounts, [second])
  const stale = deferred<ApiResult<Account[]>>()
  api.accounts = () => stale.promise
  const refresh = store.loadAccounts()
  begin(); await store.createAccount()
  stale.resolve({ status: "ok", value: [second] }); await refresh
  assert.equal(store.getSnapshot().setup.accountId, created.id)
  assert.ok(store.getSnapshot().accounts.some(account => account.id === created.id))
})

test("creation destination change also invalidates an in-flight preview", async () => {
  const { store, api, begin } = fixture()
  await store.loadAccounts(); store.setAccount(1)
  await store.setFile(new File(["fictional"], "fictional.csv"))
  const pending = deferred<Awaited<ReturnType<typeof api.previewImport>>>()
  api.previewImport = () => pending.promise
  const preview = store.preview()
  begin(); await store.createAccount()
  pending.resolve({ status: "ok", value: { token: "old", rows: [], already_imported: false } }); await preview
  assert.equal(store.getSnapshot().preview, null)
  assert.equal(store.getSnapshot().setup.accountId, created.id)
})

test("late exact reconciliation preserves a newer explicit destination and never replays creation", async () => {
  const { store, api, begin, writes } = fixture()
  await store.loadAccounts(); store.setAccount(1); begin()
  api.createAccount = async (name, operation_id) => {
    writes.push({ name, operation_id }); return { status: "uncertain", message: "unknown" }
  }
  await store.createAccount()
  const pending = deferred<ApiResult<Receipt>>()
  const operation_id = store.getSnapshot().creation!.operation_id
  api.accountCreation = () => pending.promise
  const check = store.recoverAccountCreation()
  await store.recoverAccountCreation()
  store.setAccount(2)
  pending.resolve({ status: "ok", value: { operation_id, account: created } }); await check
  assert.equal(store.getSnapshot().creation, null)
  assert.equal(store.getSnapshot().setup.accountId, 2)
  assert.equal(writes.length, 1)
})

test("invalid names never submit; definitive rejection preserves setup and unlocks only creation", async () => {
  const { store, api, begin, writes } = fixture()
  store.setAccountName(" "); await store.createAccount()
  store.setAccountName("x".repeat(101)); await store.createAccount()
  assert.equal(writes.length, 0)
  await store.loadAccounts(); store.setAccount(1)
  await store.setFile(new File(["fictional"], "fictional.csv"))
  store.setMapping({ date: "Posted" }); begin()
  const setup = structuredClone(store.getSnapshot().setup)
  api.createAccount = async () => ({ status: "rejected", code: 400, message: "invalid" })
  await store.createAccount()
  assert.equal(store.getSnapshot().creation, null)
  assert.deepEqual(store.getSnapshot().setup, setup)
  assert.equal(store.getSnapshot().accountName, created.name)
  assert.match(store.getSnapshot().accountError, /rejected/)
  store.setAccountName("Corrected fictional name")
  assert.equal(store.getSnapshot().accountName, "Corrected fictional name")
})
