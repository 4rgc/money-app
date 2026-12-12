import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { test } from "node:test"
import type { Transaction, ReviewFields } from "../src/lib/api/ledger.ts"
import { parseTransaction } from "../src/lib/api/ledger.ts"
import { createApiClient } from "../src/lib/api/client.ts"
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

const { amountDisplay, emptyFilters, filterError, filterTransactions, reviewValues, sameReview, transactionKey } =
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

test("PayPal funding is an explicit movement type, not an expense category", () => {
  const paypal = parseTransaction({
    id: 31, import_id: 2, source_row: 9, account: "Fictional chequing",
    date: "2026-06-10", description: "Fictional PayPal funding", amount_cents: -2500,
    kind: "expense", category: "Uncategorized", irregular: false, group_name: "",
    transaction_type: "paypal_transfer", transfer_status: null, paired_transaction_id: null,
    review_version: 2, paypal_transfer_status: "pending",
  })
  assert.equal(paypal.kind, "expense", "backend retains the stored expense kind")
  assert.equal(paypal.transaction_type, "paypal_transfer")
  assert.equal(paypal.paypal_transfer_status, "pending")
  assert.equal(filterTransactions([paypal], { ...emptyFilters, kind: "paypal_transfer" }).length, 1)
  assert.equal(filterTransactions([paypal], { ...emptyFilters, pending: true }).length, 0)
  assert.throws(() => parseTransaction({
    id: 31, import_id: 2, source_row: 9, account: "Fictional chequing",
    date: "2026-06-10", description: "Fictional PayPal funding", amount_cents: -2500,
    kind: "paypal_transfer", category: "Uncategorized", irregular: false, group_name: "",
    transaction_type: "paypal_transfer", transfer_status: null, paired_transaction_id: null,
    review_version: 2, paypal_transfer_status: "pending",
  }))
})

test("saving PayPal transfer from Uncategorized submits and acknowledges backend-normalized Other", async () => {
  const paypal = row(41, {
    transaction_type: "expense",
    transfer_status: null,
    paired_transaction_id: null,
    review_version: 2,
    paypal_transfer_status: null,
  })
  let submitted: Record<string, unknown> | undefined
  let saved = false
  const client = createApiClient({
    fetcher: async (input, init) => {
      const url = new URL(String(input), "http://127.0.0.1")
      const json = (value: unknown) => {
        const response = Response.json(value)
        Object.defineProperty(response, "url", { value: `http://127.0.0.1${url.pathname}` })
        return response
      }
      if (url.pathname === "/api/transactions")
        return json([saved ? { ...paypal, category: "Other", review_version: 3,
          transaction_type: "paypal_transfer", paypal_transfer_status: "pending" } : paypal])
      if (url.pathname !== "/api/update") throw new Error(`Unexpected route: ${url.pathname}`)
      submitted = JSON.parse(String(init?.body)) as Record<string, unknown>
      saved = true
      return json({
        updated: paypal.id,
        review: { kind: "expense", category: "Other", irregular: false, group_name: "" },
        transaction_type: "paypal_transfer", transfer_status: null,
        paired_transaction_id: null, review_version: 3,
      })
    },
  })
  const store = new TransactionsSessionStore(client)
  await store.refresh()
  const current = store.getSnapshot().rows[0]!
  store.edit(current, { ...reviewValues(current), kind: "paypal_transfer" })

  assert.equal(store.values(current).category, "Other")
  await store.save(current)

  assert.deepEqual(submitted?.changes, {
    kind: "paypal_transfer", category: "Other", irregular: false, group_name: "",
  })
  assert.equal(store.getSnapshot().writes[transactionKey(current.id)], undefined)
  assert.match(store.getSnapshot().messages[transactionKey(current.id)] ?? "", /Transaction saved/)
})

test("the generic Transfers queue accepts only unpaired generic Transfer rows", async () => {
  const makeClient = (payload: unknown) => createApiClient({ fetcher: async input => {
    const result = Response.json(payload)
    Object.defineProperty(result, "url", { value: `http://127.0.0.1${String(input)}` })
    return result
  } })
  const genericTransfer = {
    ...row(32), kind: "expense", category: "Other", transaction_type: "transfer",
    transfer_status: "unpaired", paired_transaction_id: null, review_version: 2,
  }
  assert.equal((await makeClient([genericTransfer]).transfers()).status, "ok")
  const paypalMovement = {
    ...row(33), kind: "expense", category: "Other", transaction_type: "paypal_transfer",
    transfer_status: null, paired_transaction_id: null, review_version: 2,
    paypal_transfer_status: "pending",
  }
  assert.notEqual((await makeClient([paypalMovement]).transfers()).status, "ok")
})

test("synchronous per-transaction save guard preserves newer and unrelated drafts and rebases only acknowledged fields", async () => {
  const original = row(), other = row(2)
  const pending = deferred<ApiResult<{ updated: number; review: ReviewFields }>>()
  let reads = 0
  const calls: { changes: ReviewFields; expected: ReviewFields }[] = []
  const store = fixture({
    transactions: async () => ({
      status: "ok",
      value: reads++ === 0 ? [original, other] : [row(1, { category: "Submitted", review_version: 1 }), other],
    }),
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
  await store.refresh()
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

test("draft retains its original type and version baseline across refreshes before save", async () => {
  const original = row(31, { review_version: 7, transaction_type: "transfer", transfer_status: "unpaired" })
  const refreshed = row(31, { review_version: 8, transaction_type: "transfer", transfer_status: "paired", paired_transaction_id: 32 })
  let reads = 0
  let submittedVersion: number | undefined
  const pending = deferred<ApiResult<{ updated: number; review: ReviewFields }>>()
  const store = fixture({
    transactions: async () => ({ status: "ok", value: [reads++ === 0 ? original : refreshed] }),
    updateTransaction: async (_id, _changes, _expected, expectedVersion) => {
      submittedVersion = expectedVersion
      return pending.promise
    },
  })
  await store.refresh()
  store.edit(original, { ...reviewValues(original), category: "Rebased later" })
  await store.refresh()
  assert.equal(store.getSnapshot().rows[0].paired_transaction_id, 32)
  const saving = store.save(refreshed)
  assert.equal(submittedVersion, 7)
  pending.resolve({ status: "conflict", message: "Expected stale draft baseline" })
  await saving
  assert.equal(store.getSnapshot().writes[transactionKey(original.id)]?.expectedVersion, 7)
  assert.equal(store.getSnapshot().drafts[transactionKey(original.id)]?.version, 7)
})

test("acknowledged pair mutation refreshes both transaction legs without discarding other drafts", async () => {
  const edited = row(601, {
    kind: "expense", transaction_type: "expense", transfer_status: null,
    paired_transaction_id: null, review_version: 2,
  })
  const otherLeg = row(602, {
    kind: "expense", transaction_type: "transfer", transfer_status: "unpaired",
    paired_transaction_id: null, review_version: 4,
  })
  const pairedEdited = row(601, {
    category: "Other", kind: "expense", transaction_type: "transfer",
    transfer_status: "paired", paired_transaction_id: 602, review_version: 3,
  })
  const pairedOther = row(602, {
    category: "Other", kind: "expense", transaction_type: "transfer",
    transfer_status: "paired", paired_transaction_id: 601, review_version: 5,
  })
  const afterAck = deferred<ApiResult<Transaction[]>>()
  let reads = 0
  const store = fixture({
    transactions: async () => reads++ === 0
      ? { status: "ok", value: [edited, otherLeg] }
      : afterAck.promise,
    updateTransaction: async () => ({
      status: "ok",
      value: {
        updated: edited.id,
        review: { kind: "expense", category: "Other", irregular: false, group_name: "" },
        transaction_type: "transfer", transfer_status: "paired", paired_transaction_id: otherLeg.id,
        review_version: 3,
      },
    }),
  })
  await store.refresh()
  store.edit(otherLeg, { ...reviewValues(otherLeg), group_name: "Keep this draft" })
  store.edit(edited, { ...reviewValues(edited), kind: "transfer", category: "Other" })
  await store.save(edited)
  assert.equal(reads, 2)
  afterAck.resolve({ status: "ok", value: [pairedEdited, pairedOther] })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(store.getSnapshot().rows.find(item => item.id === 602)?.transfer_status, "paired")
  assert.equal(store.getSnapshot().drafts[transactionKey(otherLeg.id)]?.values.group_name, "Keep this draft")
})

test("uncertain review write remains locked on failed, missing, unchanged or mismatched state; changed submitted snapshot releases without replay", async () => {
  const original = row(), desired = row(1, { category: "Submitted", review_version: 1 })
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

test("foreign-currency rows parse their original amount, currency, basis and rate date", () => {
  const parsed = parseTransaction({
    id: 5, import_id: 1, source_row: 2, account: "Fictional USD", date: "2026-11-24",
    description: "Fictional USD purchase", amount_cents: -2800, kind: "expense",
    category: "Uncategorized", irregular: false, group_name: "",
    original_currency: "USD", original_amount_minor: -2000, cad_basis: "converted", cad_rate_date: "2026-11-24",
  })
  assert.equal(parsed.cad_basis, "converted")
  assert.equal(parsed.original_amount_minor, -2000)
  assert.equal(parseTransaction({ ...parsed, original_currency: null, original_amount_minor: null,
    cad_basis: null, cad_rate_date: null }).cad_basis, null)
  assert.throws(() => parseTransaction({ ...parsed, cad_basis: "guessed" }))
})

test("converted rows show the CAD amount as converted with the original amount and rate date", () => {
  const shown = amountDisplay(row(1, { amount_cents: -2800, original_currency: "USD",
    original_amount_minor: -2000, cad_basis: "converted", cad_rate_date: "2026-11-24" }))
  assert.equal(shown.cad, "-$28.00")
  assert.equal(shown.label, "converted")
  assert.equal(shown.original, "-20.00 USD")
  assert.equal(shown.rateDate, "2026-11-24")
})

test("a row with no rate shows its CAD value as unavailable, never zero", () => {
  const shown = amountDisplay(row(2, { amount_cents: 0, original_currency: "USD",
    original_amount_minor: -500, cad_basis: "unavailable", cad_rate_date: null }))
  assert.equal(shown.cad, "Unavailable")
  assert.equal(shown.label, "no rate")
  assert.equal(shown.original, "-5.00 USD")
  assert.equal(shown.rateDate, null)
})

test("ordinary CAD rows show only the CAD amount", () => {
  const shown = amountDisplay(row(3))
  assert.equal(shown.cad, "-$12.34")
  assert.equal(shown.label, null)
  assert.equal(shown.original, null)
})

test("a yen row shows its whole-unit amount, not hundredths", () => {
  const shown = amountDisplay(row(4, { amount_cents: -455, original_currency: "JPY",
    original_amount_minor: -500, cad_basis: "converted", cad_rate_date: "2026-11-24" }))
  assert.equal(shown.original, "-500 JPY")
})
