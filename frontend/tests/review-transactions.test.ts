import assert from "node:assert/strict"
import { test } from "node:test"
import { createApiClient } from "../src/lib/api/client.ts"
import { ContractError } from "../src/lib/api/contract.ts"
import { parseReviewTransactions } from "../src/lib/api/review-transactions.ts"

const groupId = "a".repeat(64)
function fixture() {
  return {
    group_id: groupId, revision: 2, offset: 0, total: 1,
    transactions: [{
      id: 7, import_id: 2, source_row: 3, account: "Fictional card",
      date: "2026-02-03", amount_cents: -123456, description: "Fictional Café 架空",
      category: "Uncategorized", kind: "expense", review_version: 0, manual_override: false,
    }],
  }
}
function response(value: unknown) {
  const result = new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } })
  Object.defineProperty(result, "url", { value: "http://127.0.0.1/api/categorization/transactions" })
  return result
}

test("review transaction reads preserve signed integer cents and request only the selected group page", async () => {
  const calls: { input: RequestInfo | URL; init?: RequestInit }[] = []
  const api = createApiClient({ fetcher: async (input, init) => {
    calls.push({ input, init }); return response(fixture())
  } })
  assert.equal(calls.length, 0)
  assert.deepEqual(await api.reviewTransactions(groupId, 2), { status: "ok", value: fixture() })
  assert.equal(calls[0].input, `/api/categorization/transactions?group_id=${groupId}&revision=2&offset=0&limit=20`)
  assert.equal(calls[0].init?.method, "GET")
  assert.equal(calls[0].init?.cache, "no-store")
  assert.equal(calls[0].init?.body, undefined)
})

test("unsafe group, revision and page queries fail before transport", () => {
  let calls = 0
  const api = createApiClient({ fetcher: async () => { calls++; return response(fixture()) } })
  for (const [id, revision, offset, limit] of [
    ["bad", 2, 0, 20], ["g".repeat(64), 2, 0, 20], [groupId, 0, 0, 20],
    [groupId, 2.1, 0, 20], [groupId, Number.MAX_SAFE_INTEGER + 1, 0, 20],
    [groupId, 2, -1, 20], [groupId, 2, 1_000_001, 20], [groupId, 2, 0, 101],
    [groupId, 2, 0, 0],
  ] as const) assert.throws(() => api.reviewTransactions(id, revision, offset, limit), ContractError)
  assert.equal(calls, 0)
})

test("review transaction pages reject unsafe identifiers, fractional cents, duplicate rows and malformed dates", () => {
  for (const patch of [
    { id: 0 }, { import_id: -1 }, { source_row: 1.5 }, { amount_cents: -12.34 },
    { amount_cents: Number.MAX_SAFE_INTEGER + 1 }, { date: "unknown" }, { account: null },
  ]) assert.throws(() => parseReviewTransactions({
    ...fixture(), transactions: [{ ...fixture().transactions[0], ...patch }],
  }), ContractError)
  assert.throws(() => parseReviewTransactions({
    ...fixture(), total: 2, transactions: [fixture().transactions[0], fixture().transactions[0]],
  }), ContractError)
})

test("another group, revision, offset or incomplete page never passes the request identity guard", async () => {
  for (const patch of [
    { group_id: "b".repeat(64) }, { revision: 3 }, { offset: 1 },
    { total: 2 }, { total: 0 }, { transactions: [] },
  ]) {
    const api = createApiClient({ fetcher: async () => response({ ...fixture(), ...patch }) })
    assert.equal((await api.reviewTransactions(groupId, 2)).status, "failed")
  }
})

const save = {
  group_id: groupId, revision: 2, transaction_id: 7, review_version: 0,
  category: "Dining", operation_id: "c".repeat(32),
}
function receipt() {
  return {
    transaction_id: 7, category: "Dining", kind: "expense", review_version: 1,
    manual_override: true, operation_id: save.operation_id, group_id: groupId,
    group_revision: 3, remaining: 2,
  }
}
test("individual category write sends only its explicit category and revision-bound identity", async () => {
  let body: unknown
  const api = createApiClient({ fetcher: async (_input, init) => {
    body = JSON.parse(String(init?.body)); return response(receipt())
  } })
  assert.equal((await api.savePurchaseCategory(save)).status, "ok")
  assert.deepEqual(body, save)
  for (const patch of [
    { category: "Invented" }, { operation_id: "" }, { review_version: -1 },
    { transaction_id: 0 }, { revision: 0 }, { group_id: "bad" },
  ]) assert.throws(() => api.savePurchaseCategory({ ...save, ...patch }), ContractError)
})

test("individual category acknowledgments must match operation, transaction and updated revisions", async () => {
  for (const patch of [
    { transaction_id: 8 }, { category: "Health" }, { operation_id: "d".repeat(32) },
    { group_id: "b".repeat(64) }, { group_revision: 2 }, { review_version: 0 },
    { manual_override: false }, { remaining: -1 },
  ]) {
    const api = createApiClient({ fetcher: async () => response({ ...receipt(), ...patch }) })
    assert.equal((await api.savePurchaseCategory(save)).status, "uncertain")
  }
})

test("individual saved-state reads require matching transaction identity and a valid optional marker", async () => {
  for (const patch of [{ transaction_id: 8 }, { operation_id: "bad" }, { review_version: -1 }]) {
    const api = createApiClient({ fetcher: async () => response({ ...receipt(), ...patch }) })
    assert.equal((await api.purchaseCategoryState(7)).status, "failed")
  }
  const api = createApiClient({ fetcher: async () => response({ ...receipt(), operation_id: null }) })
  assert.equal((await api.purchaseCategoryState(7)).status, "ok")
})
