import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { test } from "node:test"
import type { Transaction } from "../src/lib/api/ledger.ts"

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/"))
      return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context)
    if (specifier === "./model" && context.parentURL?.endsWith("/transactions/session-store.ts"))
      return nextResolve("./model.ts", context)
    return nextResolve(specifier, context)
  },
})

const { parseTransaction, parseTransactions } = await import("../src/lib/api/ledger.ts")
const { emptyFilters, filterTransactions, reviewValues } = await import("../src/features/transactions/model.ts")
const { approvalCategory, canChooseBranches, defaultReviewEdit } = await import("../src/features/review/model.ts")
const { TransactionsSessionStore } = await import("../src/features/transactions/session-store.ts")
const { TransferStore } = await import("../src/features/review/transfer-store.ts")
const { ledgerWriteBusy } = await import("../src/lib/state/ledger-write-lock.ts")

function payload(changes: Record<string, unknown> = {}) {
  return {
    id: 1, import_id: 1, source_row: 2, account: "Fictional account", date: "2026-06-10",
    description: "Fictional account movement", amount_cents: -1000, kind: "expense",
    category: "Other", irregular: false, group_name: "", ...changes,
  }
}

test("legacy transaction payloads default new transfer metadata without breaking existing fixtures", () => {
  const row = parseTransaction(payload())
  assert.equal(row.transaction_type, "expense")
  assert.equal(row.transfer_status, null)
  assert.equal(row.paired_transaction_id, null)
  assert.equal(row.review_version, 0)
})

test("extended transaction payload validates unpaired, paired, and legacy identity", () => {
  const fields = { transaction_type: "transfer", review_version: 3 }
  assert.equal(parseTransaction(payload({ ...fields, kind: "expense", transfer_status: "unpaired", paired_transaction_id: null })).transfer_status, "unpaired")
  assert.equal(parseTransaction(payload({ ...fields, kind: "expense", transfer_status: "paired", paired_transaction_id: 2 })).paired_transaction_id, 2)
  assert.equal(parseTransaction(payload({ ...fields, kind: "transfer", transfer_status: "legacy", paired_transaction_id: null })).transfer_status, "legacy")
  for (const invalid of [
    { ...fields, kind: "expense", transfer_status: "unpaired" },
    { ...fields, kind: "transfer", transfer_status: "unpaired", paired_transaction_id: null },
    { ...fields, kind: "expense", transfer_status: "paired", paired_transaction_id: 1 },
    { ...fields, kind: "transfer", transfer_status: "legacy", paired_transaction_id: 2 },
    { ...fields, kind: "expense", transfer_status: null, paired_transaction_id: 3 },
    { ...fields, kind: "expense", transfer_status: "paired", paired_transaction_id: null },
    { ...fields, kind: "expense", transfer_status: null, paired_transaction_id: null, review_version: -1 },
  ]) assert.throws(() => parseTransaction(payload(invalid)))
  assert.throws(() => parseTransaction(payload({ ...fields, transfer_status: null, paired_transaction_id: null })))
})

test("transfer queue accepts only unique unpaired Transfer rows", () => {
  const transfer = parseTransaction(payload({
    kind: "expense", transaction_type: "transfer", transfer_status: "unpaired",
    paired_transaction_id: null, review_version: 1,
  }))
  assert.deepEqual(parseTransactions([transfer]), [transfer])
  assert.equal(transfer.amount_cents, -1000)
})

test("type-aware transaction filters and pending status distinguish an unpaired Transfer", () => {
  const transfer = parseTransaction(payload({
    kind: "expense", transaction_type: "transfer", transfer_status: "unpaired",
    paired_transaction_id: null, review_version: 1, category: "Other",
  }))
  assert.deepEqual(filterTransactions([transfer], { ...emptyFilters, kind: "transfer" }), [transfer])
  assert.deepEqual(filterTransactions([transfer], { ...emptyFilters, pending: true }), [])
})

test("choosing Transfer defaults Uncategorized to Other but preserves an explicit category", () => {
  const fallback = () => Promise.reject(new Error("not called"))
  const store = new TransactionsSessionStore({
    updateTransaction: fallback,
  } as never)
  const pending = parseTransaction(payload({ category: "Uncategorized" }))
  store.edit(pending, { ...reviewValues(pending), kind: "transfer" })
  assert.equal(store.values(pending).category, "Other")
  const chosen = parseTransaction(payload({ category: "Dining" }))
  store.edit(chosen, { ...reviewValues(chosen), kind: "transfer" })
  assert.equal(store.values(chosen).category, "Dining")
})

test("unmodified Transfer proposal approval uses the same Other default shown by Review", () => {
  const group = {
    id: "fictional-transfer-group", revision: 1, description: "Fictional transfer description",
    location: "", country: null, occurrences: 1, kind: null, proposed_kind: "transfer",
    proposed_category: null, category_scores: null, reason: null, status: "proposed",
    provenance: {}, merchant_match: null, variants: [],
  }
  const edit = defaultReviewEdit(group)
  const chosen = {
    group_id: group.id, revision: edit.revision, kind: edit.kind,
    category: approvalCategory(edit.kind, edit.category),
  }
  assert.equal(edit.category, "Other")
  assert.deepEqual(chosen, {
    group_id: "fictional-transfer-group", revision: 1, kind: "transfer", category: "Other",
  })
})

test("branch consent remains available for prepared samples and resolved ledger types only", () => {
  assert.equal(canChooseBranches("samples", ""), true)
  assert.equal(canChooseBranches("ledger", "income"), true)
  assert.equal(canChooseBranches("ledger", "unreviewed"), false)
  assert.equal(canChooseBranches("ledger", ""), false)
})

test("uncertain Transfer recovery requires the full submitted snapshot and conflict reload can explicitly rebase", async () => {
  const original = parseTransaction(payload({
    id: 501, kind: "expense", transaction_type: "transfer", transfer_status: "unpaired",
    paired_transaction_id: null, review_version: 4, category: "Other",
  }))
  const saved = parseTransaction(payload({
    id: 501, kind: "expense", transaction_type: "transfer", transfer_status: "unpaired",
    paired_transaction_id: null, review_version: 5, category: "Groceries", irregular: true,
  }))
  let writes = 0
  const store = new TransferStore({
    transfers: async () => ({ status: "ok", value: [saved] }),
    transactions: async () => ({ status: "ok", value: [saved] }),
    updateTransaction: async () => { writes++; return { status: "uncertain", message: "Fictional lost reply" } },
  } as never)
  store.edit(original, "Groceries")
  await store.save(original)
  assert.equal(ledgerWriteBusy(), true)
  await store.reloadSaved()
  assert.equal(store.getSnapshot().write?.status, "conflict")
  assert.equal(ledgerWriteBusy(), true)
  assert.equal(store.getSnapshot().compared?.irregular, true)
  assert.equal(writes, 1)
  store.rebase(saved, true)
  assert.equal(ledgerWriteBusy(), false)
  assert.equal(store.getSnapshot().write, null)
  assert.equal(store.getSnapshot().drafts[501]?.expected.irregular, true)
  assert.equal(store.getSnapshot().drafts[501]?.version, 5)
})

test("uncertain Transfer recovery accepts a full matching snapshot after a multi-step version increase and pairing", async () => {
  const original = parseTransaction(payload({
    id: 502, kind: "expense", transaction_type: "transfer", transfer_status: "unpaired",
    paired_transaction_id: null, review_version: 4, category: "Other",
  }))
  const paired = parseTransaction(payload({
    id: 502, kind: "expense", transaction_type: "transfer", transfer_status: "paired",
    paired_transaction_id: 503, review_version: 6, category: "Groceries",
  }))
  const store = new TransferStore({
    transfers: async () => ({ status: "ok", value: [] }),
    transactions: async () => ({ status: "ok", value: [paired] }),
    updateTransaction: async () => ({ status: "uncertain", message: "Fictional lost reply" }),
  } as never)
  store.edit(original, "Groceries")
  await store.save(original)
  await store.reloadSaved()
  assert.equal(store.getSnapshot().write, null)
  assert.match(store.getSnapshot().message, /does not establish which request/)
})

test("definite Transfer conflict can reload saved values and explicitly rebase the retained draft", async () => {
  const original = parseTransaction(payload({
    id: 505, kind: "expense", transaction_type: "transfer", transfer_status: "unpaired",
    paired_transaction_id: null, review_version: 2, category: "Other",
  }))
  const saved = parseTransaction(payload({
    id: 505, kind: "expense", transaction_type: "transfer", transfer_status: "unpaired",
    paired_transaction_id: null, review_version: 3, category: "Dining",
  }))
  const store = new TransferStore({
    transfers: async () => ({ status: "ok", value: [saved] }),
    transactions: async () => ({ status: "ok", value: [saved] }),
    updateTransaction: async () => ({ status: "conflict", message: "Fictional stale version" }),
  } as never)
  store.edit(original, "Groceries")
  await store.save(original)
  assert.equal(store.getSnapshot().write?.status, "conflict")
  await store.reloadSaved()
  assert.equal(store.getSnapshot().compared?.category, "Dining")
  assert.equal(store.getSnapshot().write?.status, "conflict")
  store.rebase(saved, true)
  assert.equal(store.getSnapshot().write, null)
  assert.equal(store.getSnapshot().drafts[505]?.category, "Groceries")
  assert.equal(store.getSnapshot().drafts[505]?.version, 3)
})

test("a pre-write Transfer queue read cannot overwrite the post-write refresh", async () => {
  const original = parseTransaction(payload({
    id: 504, kind: "expense", transaction_type: "transfer", transfer_status: "unpaired",
    paired_transaction_id: null, review_version: 2, category: "Other",
  }))
  const updated = parseTransaction(payload({
    id: 504, kind: "expense", transaction_type: "transfer", transfer_status: "unpaired",
    paired_transaction_id: null, review_version: 4, category: "Groceries",
  }))
  const staleRead = deferred<{ status: "ok"; value: Transaction[] }>()
  let transferReads = 0
  const store = new TransferStore({
    transfers: async () => {
      transferReads++
      if (transferReads === 1) return staleRead.promise
      return { status: "ok", value: [updated] }
    },
    transactions: async () => ({ status: "ok", value: [updated] }),
    updateTransaction: async () => ({
      status: "ok",
      value: { updated: 504, review: { kind: "expense", category: "Groceries", irregular: false, group_name: "" }, transaction_type: "transfer", review_version: 4 },
    }),
  } as never)
  const loading = store.load()
  store.edit(original, "Groceries")
  await store.save(original)
  staleRead.resolve({ status: "ok", value: [original] })
  await loading
  await Promise.resolve()
  assert.equal(store.getSnapshot().rows[0]?.category, "Groceries")
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
