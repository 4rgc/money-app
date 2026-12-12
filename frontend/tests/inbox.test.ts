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
  assert.equal(impactText({ ...list[0], settles_count: 12, settles_cents: 34000 }, cents => `$${cents / 100}`), "Settles 12 transactions, $340")
  assert.equal(impactText({ ...list[0], settles_count: 1, settles_cents: 500 }, cents => `$${cents / 100}`), "Settles 1 transaction, $5")
})
test("a count that disagrees with the questions is a contract error", () => {
  assert.throws(() => parseInbox({ questions: [question("a")], count: 2 }))
  assert.throws(() => parseInbox({ questions: [{ ...question("a"), kind: "other" }], count: 1 }))
})

const unreadable = {
  id: "unreadable:g1", kind: "unreadable", title: "We couldn't read this PayPal activity", account: "Fictional PayPal",
  date: "2026-11-20", reason: "Unsupported legacy authorization combination.", settles_count: 2, settles_cents: 0,
  rows: [{ date: "11/20/2026", type: "General Authorization", name: "Fictional Hazel", amount: "-13.17", currency: "CAD", status: "Completed" }],
}
test("an unreadable group carries raw rows and the parser reason", () => {
  const [found] = parseInbox({ questions: [unreadable], count: 1 }).questions
  assert.equal(found.kind === "unreadable" && found.rows[0].currency, "CAD")
  assert.throws(() => parseInbox({ questions: [{ ...unreadable, rows: [{ date: "x" }] }], count: 1 }))
})
test("unreadable impact counts the PayPal rows held out of totals", () => {
  const [found] = parseInbox({ questions: [unreadable], count: 1 }).questions
  assert.equal(impactText(found, cents => `$${cents / 100}`), "Keeps 2 PayPal rows out of your totals")
})

// The store binds `fetch` once when it loads, so one stub forwards to whichever handler a test sets.
let handler: () => Promise<Response> = () => Promise.reject(new Error("no handler"))
globalThis.fetch = (() => handler()) as typeof fetch
const jsonResponse = (body: unknown) => {
  const response = new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
  Object.defineProperty(response, "url", { value: "http://127.0.0.1/api/inbox" })
  return response
}

test("a background count refresh cannot supersede a visit that is still loading", async () => {
  const pending: Array<(body: unknown) => void> = []
  handler = () => new Promise<Response>(resolve => { pending.push(body => resolve(jsonResponse(body))) })
  const { refreshInbox, inboxState } = await import("../src/features/inbox/store.ts")
  const visit = refreshInbox(true)
  const background = refreshInbox()
  assert.equal(pending.length, 1)
  pending[0]({ questions: ["a", "b"].map(question), count: 2 })
  await Promise.all([visit, background])
  assert.equal(inboxState().questions.length, 2)
  assert.equal(inboxState().count, 2)
})

test("a visit whose read fails still releases the guard, so a later background refresh runs", async () => {
  let calls = 0
  handler = () => { calls += 1; return Promise.reject(new Error("fictional network failure")) }
  const { refreshInbox, inboxState } = await import("../src/features/inbox/store.ts")
  await refreshInbox(true).catch(() => undefined)
  assert.equal(calls, 1)
  assert.notEqual(inboxState().error, "")
  await refreshInbox().catch(() => undefined)
  assert.equal(calls, 2)
})
