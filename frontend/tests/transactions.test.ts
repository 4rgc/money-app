import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { test } from "node:test"
import type { Transaction, ReviewFields } from "../src/lib/api/ledger.ts"
import type { ApiResult } from "../src/lib/api/transport.ts"

// Production uses Vite aliases and extensionless feature imports. Resolve those
// at this test boundary instead of rewriting production modules or copying logic.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context)
    }
    if (specifier === "./model" && context.parentURL?.endsWith("/transactions/session-store.ts"))
      return nextResolve("./model.ts", context)
    return nextResolve(specifier, context)
  },
})

const { emptyFilters, filterError, filterTransactions, reviewValues, sameReview, transactionKey } =
  await import("../src/features/transactions/model.ts")
const { TransactionsSessionStore } = await import("../src/features/transactions/session-store.ts")
type Api = NonNullable<ConstructorParameters<typeof TransactionsSessionStore>[0]>

function row(id = 1, changes: Partial<Transaction> = {}): Transaction {
  return {
    id, import_id: 1, source_row: id + 1, account: "Fictional checking",
    date: "2026-06-10", description: `Fictional transaction ${id}`, amount_cents: -1234,
    kind: "expense", category: "Uncategorized", irregular: false, group_name: "", ...changes,
  }
}

function fixture(overrides: Partial<Api> = {}) {
  const fallback = () => { throw new Error("Unexpected API operation in fictional unit test") }
  const api = new Proxy(overrides, {
    get(target, property) {
      if (property in target) return target[property as keyof Api]
      return fallback
    },
  }) as Api
  return new TransactionsSessionStore(api)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

test("amount bounds are exact, inclusive, absolute integer cents through the safe integer limit", () => {
  const records = [
    row(1, { amount_cents: -29 }), row(2, { amount_cents: 29 }),
    row(3, { amount_cents: -30 }), row(4, { amount_cents: 0 }),
    row(5, { amount_cents: Number.MAX_SAFE_INTEGER }),
  ]
  assert.deepEqual(filterTransactions(records, { ...emptyFilters, minimum: ".29", maximum: "0.29" }).map((item) => item.id), [1, 2])
  assert.deepEqual(filterTransactions(records, { ...emptyFilters, minimum: "0", maximum: "0" }).map((item) => item.id), [4])
  assert.deepEqual(filterTransactions(records, {
    ...emptyFilters, minimum: "90071992547409.91", maximum: "90071992547409.91",
  }).map((item) => item.id), [5])
  assert.equal(records[0].amount_cents, -29)
})

test("invalid precision, signed negative bounds, scientific notation, overflow and reversed ranges fail closed", () => {
  for (const amount of ["0.001", "-0.01", "1e2", "1,000.00", "NaN", "Infinity", "90071992547409.92"]) {
    const filters = { ...emptyFilters, minimum: amount }
    assert.match(filterError(filters), /non-negative CAD amounts/)
    assert.deepEqual(filterTransactions([row()], filters), [])
  }
  assert.match(filterError({ ...emptyFilters, minimum: "12.35", maximum: "12.34" }), /Minimum amount/)
  assert.match(filterError({ ...emptyFilters, from: "2026-06-11", to: "2026-06-10" }), /Date from/)
})

test("all filters compose with merchant OR description search and saved pending semantics", () => {
  const target = row(1, {
    merchant_name: "Fictional NEEDLE Identity", category: "Custom Equipment",
    irregular: true, amount_cents: -29,
  })
  const filters = {
    ...emptyFilters, search: "needle", from: "2026-06-10", to: "2026-06-10",
    minimum: ".29", maximum: ".29", category: "EQUIPMENT", kind: "expense",
    account: target.account, regularity: "irregular",
  }
  const records = [
    target, row(2, { ...target, id: 2, account: "Fictional savings" }),
    row(3, { ...target, id: 3, kind: "transfer" }),
    row(4, { ...target, id: 4, irregular: false }),
    row(5, { ...target, id: 5, date: "2026-06-11" }),
    row(6, { ...target, id: 6, amount_cents: -30 }),
    row(7, { ...target, id: 7, category: "Other" }),
  ]
  assert.deepEqual(filterTransactions(records, filters), [target])
  assert.deepEqual(filterTransactions([row(8, { description: "Fictional NEEDLE description" })], {
    ...emptyFilters, search: " needle ",
  }).map((item) => item.id), [8])
  assert.deepEqual(filterTransactions([
    row(1), row(2, { kind: "unreviewed", category: "Home" }),
    row(3, { kind: "transfer" }), row(4, { kind: "expense", category: "Home" }),
  ], { ...emptyFilters, pending: true }).map((item) => item.id), [1, 2])
})

test("review snapshots and equality keep kind, category, regularity and group independent", () => {
  const original = row()
  const snapshot = reviewValues(original)
  assert.deepEqual(Object.keys(snapshot).sort(), ["category", "group_name", "irregular", "kind"])
  for (const change of [
    { kind: "transfer" as const }, { category: "Freeform category" },
    { irregular: true }, { group_name: "Fictional project" },
  ]) assert.equal(sameReview(snapshot, { ...snapshot, ...change }), false)
  snapshot.category = "Draft"
  assert.equal(original.category, "Uncategorized")
})

test("synchronous per-transaction save guard preserves newer and unrelated drafts and rebases only acknowledged fields", async () => {
  const original = row(), other = row(2)
  const pending = deferred<ApiResult<{ updated: number; review: ReviewFields }>>()
  const calls: { changes: ReviewFields; expected: ReviewFields }[] = []
  const store = fixture({
    transactions: async () => ({ status: "ok", value: [original, other] }),
    updateTransaction: async (_id, changes, expected) => {
      calls.push({ changes: { ...changes }, expected: { ...expected } })
      return pending.promise
    },
  })
  await store.refresh()
  store.edit(original, { ...reviewValues(original), category: "Submitted" })
  store.edit(other, { ...reviewValues(other), group_name: "Unrelated draft" })
  const saving = store.save(original)
  await store.save(original)
  assert.equal(calls.length, 1)
  store.edit(original, { ...reviewValues(original), category: "Newer draft" })
  pending.resolve({ status: "ok", value: { updated: original.id, review: calls[0].changes } })
  await saving
  assert.equal(store.values(original).category, "Newer draft")
  assert.equal(store.values(other).group_name, "Unrelated draft")
  assert.equal(store.getSnapshot().rows[0].category, "Submitted")
  assert.equal(store.getSnapshot().drafts[transactionKey(original.id)].expected.category, "Submitted")
  assert.equal(store.getSnapshot().writes[transactionKey(original.id)], undefined)
  assert.equal(original.amount_cents, -1234)
})

test("conflict reload compares saved state without replacing draft or clearing lock until explicit rebase", async () => {
  const original = row(), current = row(1, { category: "Other tab saved" })
  let saves = 0
  const store = fixture({
    transactions: async () => ({ status: "ok", value: [current] }),
    updateTransaction: async () => { saves += 1; return { status: "conflict", message: "Fictional conflict" } },
  })
  store.edit(original, { ...reviewValues(original), category: "My draft" })
  await store.save(original)
  await store.reloadSaved(original.id)
  await store.save(current)
  assert.equal(saves, 1)
  assert.equal(store.values(current).category, "My draft")
  assert.equal(store.getSnapshot().comparisons[transactionKey(original.id)].category, "Other tab saved")
  store.rebase(original.id, true)
  assert.equal(store.getSnapshot().writes[transactionKey(original.id)], undefined)
  assert.equal(store.getSnapshot().drafts[transactionKey(original.id)].expected.category, "Other tab saved")
})

test("uncertain review write remains locked on failed, missing, unchanged or mismatched state; changed submitted snapshot releases without replay", async () => {
  const original = row(), desired = row(1, { category: "Submitted" })
  let reads: ApiResult<Transaction[]> = { status: "failed", message: "Fictional unavailable", retryable: true }
  let saves = 0
  const store = fixture({
    transactions: async () => reads,
    updateTransaction: async () => { saves += 1; return { status: "uncertain", message: "Fictional lost reply" } },
  })
  store.edit(original, reviewValues(desired))
  await store.save(original)
  for (const result of [
    { status: "failed", message: "Fictional unavailable", retryable: true },
    { status: "ok", value: [] },
    { status: "ok", value: [original] },
    { status: "ok", value: [row(1, { category: "Different write" })] },
  ] satisfies ApiResult<Transaction[]>[]) {
    reads = result
    await store.reloadSaved(original.id)
    store.rebase(original.id, true)
    await store.save(original)
    assert.equal(store.getSnapshot().writes[transactionKey(original.id)]?.status, "uncertain")
    assert.equal(saves, 1)
  }
  reads = { status: "ok", value: [desired] }
  await store.reloadSaved(original.id)
  assert.equal(store.getSnapshot().writes[transactionKey(original.id)], undefined)
  assert.match(store.getSnapshot().messages[transactionKey(original.id)], /does not establish which request/)
  assert.equal(saves, 1)
})

test("no-op uncertain save cannot be proven by identical current fields", async () => {
  const original = row()
  const store = fixture({
    transactions: async () => ({ status: "ok", value: [original] }),
    updateTransaction: async () => ({ status: "uncertain", message: "Fictional lost reply" }),
  })
  await store.save(original)
  await store.reloadSaved(original.id)
  assert.equal(store.getSnapshot().writes[transactionKey(original.id)]?.status, "uncertain")
})

test("uncertain rule resolution cannot prove the exact saved scope and does not unlock or replay", async () => {
  const original = row(1, { category: "Custom category" })
  let saves = 0
  const store = fixture({
    saveMerchantRule: async () => { saves += 1; return { status: "uncertain", message: "Fictional lost reply" } },
    resolveMerchantRule: async () => ({
      status: "ok", value: { status: "confirmed", reason: "confirmed_user_rule", category: "Custom category" },
    }),
  })
  store.editKnowledge(original, {
    merchantId: "", name: "", country: "", remember: false,
    allAccounts: false, institution: "", alwaysReview: false, includeCategory: true,
  })
  await store.saveKnowledge(original)
  await store.reconcileKnowledge()
  await store.saveKnowledge(original)
  assert.equal(store.getSnapshot().knowledgeWrite?.status, "uncertain")
  assert.match(store.getSnapshot().knowledgeMessages[transactionKey(original.id)], /do not prove the exact saved rule and scope/)
  assert.equal(saves, 1)
})

test("same-name merchant reconciliation offers explicit identities, never automatic name-based acknowledgment", async () => {
  const original = row()
  let creates = 0
  const merchants = ["101", "102"].map((id) => ({ source: "user" as const, id, name: "Fictional duplicate", country: "CA" }))
  const store = fixture({
    createMerchant: async () => { creates += 1; return { status: "uncertain", message: "Fictional lost reply" } },
    userMerchants: async () => ({ status: "ok", value: merchants }),
  })
  store.editKnowledge(original, {
    merchantId: "", name: "Fictional duplicate", country: "CA", remember: false,
    allAccounts: false, institution: "", alwaysReview: false, includeCategory: false,
  })
  await store.createMerchant(original)
  await store.reconcileKnowledge()
  assert.equal(store.getSnapshot().knowledgeWrite?.status, "uncertain")
  assert.deepEqual(store.getSnapshot().knowledgeCandidates, merchants)
  assert.equal(store.form(original).merchantId, "")
  store.useExistingMerchant("not-a-candidate")
  assert.equal(store.getSnapshot().knowledgeWrite?.status, "uncertain")
  store.useExistingMerchant("102")
  assert.equal(store.getSnapshot().knowledgeWrite, null)
  assert.equal(store.form(original).merchantId, "102")
  assert.equal(creates, 1)
})
