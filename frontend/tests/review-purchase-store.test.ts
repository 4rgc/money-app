import assert from "node:assert/strict"
import { test } from "node:test"
import { ReviewPurchaseStore } from "../src/features/review/purchase-store.ts"
import type { PurchaseSave, PurchaseState, ReviewTransaction } from "../src/lib/api/review-transactions.ts"
import type { createApiClient } from "../src/lib/api/client.ts"
import type { ApiResult } from "../src/lib/api/transport.ts"

const groupId = "a".repeat(64)
const row: ReviewTransaction = {
  id: 1, import_id: 1, source_row: 2, date: "2026-01-02", description: "Fictional market",
  amount_cents: -1237, account: "Fictional card", kind: "expense",
  category: "Uncategorized", review_version: 0, manual_override: false,
}
function saved(input: PurchaseSave): PurchaseState {
  return { transaction_id: input.transaction_id, category: input.category, kind: row.kind,
    review_version: input.review_version + 1, manual_override: true, operation_id: input.operation_id }
}
function receipt(input: PurchaseSave) {
  return { ...saved(input), group_id: input.group_id, group_revision: input.revision + 1, remaining: 2 }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
type Api = Pick<ReturnType<typeof createApiClient>, "savePurchaseCategory" | "purchaseCategoryState">
function fixture(overrides: Partial<Api> = {}) {
  const calls: PurchaseSave[] = [], changed: string[] = []
  let locked = false
  const api: Api = {
    savePurchaseCategory: async input => { calls.push(input); return { status: "ok", value: receipt(input) } },
    purchaseCategoryState: async () => ({ status: "failed", message: "Unavailable", retryable: true }),
    ...overrides,
  }
  const store = new ReviewPurchaseStore(api, {
    acquire: () => { if (locked) return false; locked = true; return true },
    release: () => { locked = false }, changed: id => { changed.push(id) },
  })
  return { store, calls, changed, locked: () => locked, setLocked: (value: boolean) => { locked = value } }
}
test("individual category save is one-off, revision-bound and locked until fresh group membership loads", async () => {
  const { store, calls, changed, locked } = fixture()
  store.edit(row, groupId, 1, "Dining")
  await store.save(row, groupId, 1)
  assert.equal(calls.length, 1)
  assert.deepEqual(Object.keys(calls[0]).sort(), ["category", "group_id", "operation_id", "review_version", "revision", "transaction_id"])
  assert.equal(calls[0].category, "Dining")
  assert.match(calls[0].operation_id, /^[a-f0-9]{32}$/)
  assert.deepEqual(changed, [groupId])
  assert.equal(store.getSnapshot().drafts[row.id], undefined)
  assert.equal(store.getSnapshot().operation?.status, "refresh")
  assert.equal(locked(), true)
  store.completeRefresh(0)
  assert.equal(locked(), true)
  store.completeRefresh(store.getSnapshot().refreshToken)
  assert.equal(locked(), false)
  assert.equal(store.getSnapshot().operation, null)
})

test("synchronous save lock prevents double submit and preserves unrelated and later drafts", async () => {
  const result = deferred<ApiResult<ReturnType<typeof receipt>>>()
  let calls = 0
  const { store } = fixture({ savePurchaseCategory: async () => { calls++; return result.promise } })
  store.edit(row, groupId, 1, "Dining")
  const saving = store.save(row, groupId, 1)
  await store.save(row, groupId, 1)
  const request = store.getSnapshot().operation!.request
  store.edit(row, groupId, 1, "Shopping")
  store.edit({ ...row, id: 2 }, groupId, 1, "Health")
  result.resolve({ status: "ok", value: receipt(request) })
  await saving
  assert.equal(calls, 1)
  assert.equal(store.getSnapshot().drafts[1].category, "Shopping")
  assert.equal(store.getSnapshot().drafts[2].category, "Health")
  assert.equal(store.getSnapshot().rows[1].category, "Dining")
})

test("a group confirmation's shared gate prevents starting an individual save", async () => {
  const { store, calls, setLocked } = fixture()
  store.edit(row, groupId, 1, "Dining")
  setLocked(true)
  await store.save(row, groupId, 1)
  assert.equal(calls.length, 0)
  assert.equal(store.getSnapshot().drafts[1].category, "Dining")
})

test("definitive rejection releases the save lock but does not discard the draft", async () => {
  const { store, locked } = fixture({ savePurchaseCategory: async () => ({ status: "rejected", code: 400, message: "Invalid choice" }) })
  store.edit(row, groupId, 1, "Dining")
  await store.save(row, groupId, 1)
  assert.equal(locked(), false)
  assert.equal(store.getSnapshot().operation, null)
  assert.equal(store.getSnapshot().drafts[1].category, "Dining")
})

test("conflicts retain their lock and draft until saved state is compared and explicitly discarded", async () => {
  const { store, locked } = fixture({
    savePurchaseCategory: async () => ({ status: "conflict", message: "Changed" }),
    purchaseCategoryState: async () => ({ status: "ok", value: {
      transaction_id: 1, category: "Health", kind: "expense", review_version: 1, manual_override: true, operation_id: null,
    } }),
  })
  store.edit(row, groupId, 1, "Dining")
  await store.save(row, groupId, 1)
  store.discardConflict()
  assert.equal(store.getSnapshot().operation?.status, "conflict")
  await store.reloadSaved()
  assert.equal(store.getSnapshot().comparison?.category, "Health")
  assert.equal(store.getSnapshot().drafts[1].category, "Dining")
  assert.equal(locked(), true)
  store.discardConflict()
  store.completeRefresh(store.getSnapshot().refreshToken)
  assert.equal(locked(), false)
  assert.match(store.getSnapshot().message, /correction was discarded/)
  assert.doesNotMatch(store.getSnapshot().message, /^Category saved/)
})

test("lost reply reconciles only the exact operation marker and saved values, without replay", async () => {
  let calls = 0, current: PurchaseState | null = null
  const { store, locked } = fixture({
    savePurchaseCategory: async () => { calls++; return { status: "uncertain", message: "Lost reply" } },
    purchaseCategoryState: async () => current ? { status: "ok", value: current } : { status: "failed", message: "offline", retryable: true },
  })
  store.edit(row, groupId, 1, "Dining")
  await store.save(row, groupId, 1)
  const request = store.getSnapshot().operation!.request
  await store.reloadSaved()
  assert.equal(locked(), true)
  for (const patch of [
    { operation_id: null }, { operation_id: "b".repeat(32) }, { category: "Health" },
    { review_version: 0 }, { review_version: 2 }, { manual_override: false }, { kind: "transfer" },
  ]) {
    current = { ...saved(request), ...patch }
    await store.reloadSaved()
    assert.equal(store.getSnapshot().operation?.status, "uncertain")
  }
  current = saved(request)
  await store.reloadSaved()
  assert.equal(store.getSnapshot().operation?.status, "refresh")
  store.completeRefresh(store.getSnapshot().refreshToken)
  assert.equal(locked(), false)
  assert.equal(calls, 1)
})

test("a schema-valid success with changed type remains uncertain", async () => {
  const { store } = fixture({
    savePurchaseCategory: async input => ({ status: "ok", value: { ...receipt(input), kind: "transfer" } }),
  })
  store.edit(row, groupId, 1, "Dining")
  await store.save(row, groupId, 1)
  assert.equal(store.getSnapshot().operation?.status, "uncertain")
  assert.equal(store.getSnapshot().drafts[1].category, "Dining")
})
