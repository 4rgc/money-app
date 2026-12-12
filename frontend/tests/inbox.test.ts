import assert from "node:assert/strict"
import { test } from "node:test"
import { parseInbox } from "../src/lib/api/inbox.ts"
import { arrange, impactText, newIds } from "../src/features/inbox/model.ts"

const question = (id: string) => ({
  id, kind: "category", title: `What category is ${id}?`, account: "Fictional PayPal", date: "2026-11-20",
  amount_cents: -1000, description: id, details: "", evidence: "No confirmed rule matches this PayPal purchase.",
  settles_count: 1, settles_cents: 1000, transaction_ids: [1],
})
const list = parseInbox({ questions: ["a", "b", "c"].map(question), count: 3 }).questions

test("Later moves a question to the end and keeps the others in order", () => {
  assert.deepEqual(arrange(list, new Set(["a"])).map(q => q.id), ["b", "c", "a"])
  assert.deepEqual(arrange(list, new Set()).map(q => q.id), ["a", "b", "c"])
})
test("only questions absent from an earlier visit are New", () => {
  assert.equal(newIds(list, null).size, 0)
  assert.deepEqual([...newIds(list, new Set(["a", "c"]))], ["b"])
})
test("impact text states count and total", () => {
  assert.equal(impactText(12, 34000, cents => `$${cents / 100}`), "Settles 12 transactions, $340")
  assert.equal(impactText(1, 500, cents => `$${cents / 100}`), "Settles 1 transaction, $5")
})
test("a count that disagrees with the questions is a contract error", () => {
  assert.throws(() => parseInbox({ questions: [question("a")], count: 2 }))
  assert.throws(() => parseInbox({ questions: [{ ...question("a"), kind: "other" }], count: 1 }))
})
