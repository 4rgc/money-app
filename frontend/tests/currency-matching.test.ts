import assert from "node:assert/strict"
import { test } from "node:test"
import { parseCandidates, parseMatchPreview, parseMatchReceipt, parseNativePurchases, chargeIdentity,
  categoryReceiptMatches, matchReceiptMatches, purchaseKey } from "../src/lib/api/currency-matching.ts"
import { createCurrencyMatchingClient } from "../src/lib/api/currency-matching-client.ts"
import { CurrencyMatchStore } from "../src/features/review/matching/store.ts"
import { NativeCategoryStore } from "../src/features/review/matching/category-store.ts"
import { chargeHeadline, durationText, differenceText, formatMinor, limitText, outcomeText, protectionText, timeText, valueText,
  receiptSentences } from "../src/features/review/matching/model.ts"
import { payloadHash } from "../src/lib/api/planning.ts"
import { ledgerWriteBusy } from "../src/lib/state/ledger-write-lock.ts"

const group = "a".repeat(64), event = "b".repeat(64), workspace = "fictional-workspace"
const expected = (over = {}) => ({ status: "available", reason: null, method: "account_rule", expected_currency: "CAD", expected_amount_minor: -1360,
  rule_id: 1, rule_revision: 1, rate_observation_ids: [3], rate_requested_date: "2017-01-04", rate_date: "2017-01-04",
  used_preceding_business_day: false, fee_applied: false, ...over })
const item = (rank: number, over: Record<string, unknown> = {}, charge: Record<string, unknown> = {}) => ({
  charge: { source_id: null, transaction_id: rank, import_id: 2, source_row: rank + 1, account_id: 2, currency: "CAD", amount_minor: -1500,
    source_date: "2017-01-04", source_time: null, source_timezone: null, timestamp_utc: null, source_revision: null,
    description: `Fictional charge ${rank}`, review_version: 0, ...charge },
  account_name: "Fictional Amex", charge_precision: "date", expected: expected(), compatible: true,
  time_distance: { precision: "date", seconds: null, days: 0 }, value_difference_minor: 140, within_time_limit: true, within_value_limit: false,
  qualifies: false, protections: [], auto_eligible: false, reasons: ["value_outside_limit"], claimed_by: [], rank, ...over })
const candidates = (items = [item(1)], over: Record<string, unknown> = {}) => ({
  policy: "paypal-account-expected-match-v2", snapshot_id: "c".repeat(64), versions: { policy: "p", rules: [[1, 1]], rate_batch_id: "d".repeat(64) },
  purchase: { group_id: group, event_key: event, state: "open", account_id: 1, account_name: "Fictional PayPal wallet", currency: "USD", precision: 2,
    amount_minor: -1000, date: "2017-01-04", time: "10:00:00", timezone: "PST", time_precision: "date", cad_amount_cents: null, cad_authority: null },
  outcome: { status: "review", reasons: ["no_qualifying_charge"], qualifying_count: 0, unavailable_expectations: [] },
  offset: 0, limit: 20, total: items.length, incompatible_count: 0, items, ...over })
const matchResult = (over = {}) => ({ policy: "paypal-currency-match-v1", authority: "manual", snapshot_id: "c".repeat(64),
  purchase: { group_id: group, event_key: event, currency: "USD", amount_minor: -1000, date: "2017-01-04", account_name: "Fictional PayPal wallet", incoming_event_key: "e".repeat(64) },
  charge: { source_id: 3, transaction_id: 1, account_id: 2, account_name: "Fictional Amex", currency: "CAD", amount_minor: -1500, date: "2017-01-04", description: "Fictional charge 1" },
  expected: expected(), value_difference_minor: 140, time_distance: { precision: "date", seconds: null, days: 0 }, created_source: true, protected_consent: false,
  pool: { total: 1, qualifying_count: 0 }, actual_cad_cost: { before_cents: null, after_cents: -1500, cad_value_needed: false },
  purchase_transaction_id: 2, conditions_cleared: ["matching_needed", "cad_value_unavailable"], conditions_remaining: [], excluded_funding: true,
  workspace_id: workspace, include_protected: false, ...over })
const preview = (over = {}) => ({ ...matchResult(over), preview_token: "f".repeat(64) })
function reply(value: unknown, path: string, status = 200) {
  const response = Response.json(value, { status })
  Object.defineProperty(response, "url", { value: `http://127.0.0.1${path}` })
  return response
}

test("candidate contracts accept ranked native and CAD charges and reject incoherent pages", () => {
  const parsed = parseCandidates(candidates([item(1), item(2, {}, { source_id: 9, transaction_id: null, description: null, currency: "USD" })]))
  assert.equal(parsed.items[1].charge.description, null)
  assert.notEqual(chargeIdentity(parsed.items[0].charge), chargeIdentity(parsed.items[1].charge))
  for (const bad of [
    candidates([item(1), item(1)]),
    candidates([item(1)], { total: 0 }),
    candidates([item(1)], { snapshot_id: "short" }),
    candidates([item(1, { value_difference_minor: -1 })]),
    candidates([item(1, { auto_eligible: true })]),
    candidates([item(1, { expected: expected({ expected_amount_minor: null }) })]),
    candidates([item(1, {}, { source_id: null, transaction_id: null })]),
    candidates([], { purchase: { ...candidates().purchase, state: "matched" }, total: 1 }),
    candidates([item(1)], { purchase: { ...candidates().purchase, precision: 0 } }),
  ]) assert.throws(() => parseCandidates(bad))
})

test("match preview and receipt contracts bind the CAD cost to the remaining conditions", () => {
  assert.equal(parseMatchPreview(preview()).actual_cad_cost.after_cents, -1500)
  assert.throws(() => parseMatchPreview(preview({ actual_cad_cost: { before_cents: null, after_cents: null, cad_value_needed: false } })))
  assert.throws(() => parseMatchPreview(preview({ conditions_remaining: ["cad_value_unavailable"] })))
  const usd = preview({ actual_cad_cost: { before_cents: null, after_cents: null, cad_value_needed: true }, conditions_remaining: ["cad_value_unavailable"], conditions_cleared: ["matching_needed"] })
  assert.match(receiptSentences(usd).join(" "), /still has no CAD value/)
  assert.throws(() => parseMatchReceipt({ operation_id: "1".repeat(32), kind: "paypal_reconcile", payload_hash: "a".repeat(64), result: matchResult() }))
})

test("native purchase page contract keeps matching and CAD conditions distinct", () => {
  const row = { group_id: group, event_key: event, date: "2017-01-04", description: "Fictional Cafe", account_id: 1, account_name: "Fictional PayPal wallet",
    currency: "USD", precision: 2, amount_minor: -1000, cad_amount_cents: null, cad_authority: null, valuation_status: "unavailable", transaction_id: null,
    category: "Uncategorized", irregular: false, group_name: "", review_version: 1, manual_override: false, matching_state: "open", matching_needed: true,
    conditions: ["category_review", "matching_needed", "cad_value_unavailable"] }
  const page = (items: unknown[], over = {}) => ({ state: "all", offset: 0, limit: 20, total: items.length, items, workspace_id: workspace, ...over })
  assert.equal(parseNativePurchases(page([row])).items[0].conditions.length, 3)
  assert.throws(() => parseNativePurchases(page([{ ...row, matching_needed: false }])))
  assert.throws(() => parseNativePurchases(page([{ ...row, valuation_status: "actual_cad" }])))
  assert.throws(() => parseNativePurchases(page([row, row])))
})

test("sentences name accounts, amounts, differences and reasons", () => {
  const parsed = parseCandidates(candidates([item(1, { time_distance: { precision: "timestamp", seconds: 3600, days: null }, value_difference_minor: 12, qualifies: true, within_value_limit: true,
    reasons: [] }, { amount_minor: -13952 }), item(2, { protections: ["manual_decision"] })]))
  const [first, second] = parsed.items
  assert.equal(chargeHeadline(first), "Fictional Amex charge of CAD 139.52 on Jan 4, 2017")
  assert.equal(timeText(first), "Posted about 1 hour apart from the purchase.")
  assert.equal(valueText(first), "12¢ more than the expected CAD 13.60.")
  assert.equal(limitText(first), "Within both automatic limits.")
  assert.match(limitText(second), /50 cents or more from the expected amount/)
  assert.match(protectionText("manual_decision", "Fictional Amex"), /explicit consent/)
  assert.equal(durationText(90), "2 minutes")
  assert.equal(durationText(5400), "1 hour 30 minutes")
  assert.equal(differenceText("USD", 5), "5¢")
  assert.equal(formatMinor("JPY", -1200), "JPY 1,200")
  assert.match(outcomeText(parsed).body, /within 24 hours of the purchase/)
  const unavailable = item(3, { expected: expected({ status: "unavailable", reason: "no_rule", expected_currency: null, expected_amount_minor: null }), value_difference_minor: null })
  assert.match(valueText(parseCandidates(candidates([unavailable])).items[0]), /no foreign-currency rule is saved for this account/)
  assert.equal(outcomeText(parseCandidates(candidates([], { purchase: { ...candidates().purchase, state: "no_incoming_funds" }, total: 0 }))).title, "Matching is not available yet")
})

function storeFixture(options: { pages?: ReturnType<typeof candidates>[]; applyFails?: boolean; operation?: "absent" | "saved" | "broken"; workspaceId?: () => string | null } = {}) {
  let reads = 0, writes = 0, payload: Record<string, unknown> = {}
  const pages = options.pages ?? [candidates()]
  const api = createCurrencyMatchingClient({ fetcher: async (path, init) => {
    const url = String(path)
    if (url.includes("/currency-candidates")) return reply(pages[Math.min(reads++, pages.length - 1)], url)
    if (url.includes("/native-purchases")) return reply({ state: "all", offset: 0, limit: 20, total: 0, items: [], workspace_id: workspace }, url)
    if (url.endsWith("/currency-match/preview")) return reply(preview(), url)
    if (url.includes("/currency-match/operations")) {
      if (options.operation === "saved") {
        const body = { operation_id: payload.operation_id, kind: "paypal_currency_match", payload_hash: await payloadHash(payload), result: matchResult() }
        return reply({ status: "saved", receipt: body, workspace_id: workspace }, url)
      }
      if (options.operation === "broken") return reply({ status: "saved", receipt: { operation_id: "9".repeat(32), kind: "paypal_currency_match", payload_hash: "a".repeat(64), result: matchResult() }, workspace_id: workspace }, url)
      return reply({ status: "absent", receipt: null, workspace_id: workspace }, url)
    }
    writes++; payload = JSON.parse(String(init?.body))
    if (options.applyFails) throw new Error("fictional lost reply")
    const receipt = { operation_id: payload.operation_id, kind: "paypal_currency_match", payload_hash: await payloadHash(payload), result: matchResult() }
    return reply({ result: matchResult(), receipt }, url)
  } })
  const store = new CurrencyMatchStore(api, options.workspaceId ?? (() => workspace))
  return { store, reads: () => reads, writes: () => writes, submitted: () => payload }
}
const key = purchaseKey(group, event)

test("choosing a charge never writes: preview and explicit confirmation are required", async () => {
  const { store, writes } = storeFixture()
  await store.open(key)
  const page = store.entry(key).candidates!
  store.select(key, page.items[0], "Fictional Amex CAD 15.00")
  assert.equal(store.entry(key).preview, null)
  await store.apply(key)
  assert.equal(writes(), 0)
  await store.preview(key)
  assert.ok(store.entry(key).preview)
  await store.apply(key)
  assert.equal(writes(), 0, "preview alone is not confirmation")
  store.confirm(key, true)
  await store.apply(key)
  assert.equal(writes(), 1)
  assert.equal(ledgerWriteBusy(), false)
  assert.equal(store.entry(key).saved?.purchase_transaction_id, 2)
  assert.equal(store.entry(key).intent, null)
})

test("a changed snapshot discards the preview and confirmation but keeps the choice", async () => {
  const { store, writes } = storeFixture({ pages: [candidates(), candidates([item(1), item(2)], { snapshot_id: "9".repeat(64) })] })
  await store.open(key)
  store.select(key, store.entry(key).candidates!.items[0], "Fictional Amex CAD 15.00")
  await store.preview(key)
  store.confirm(key, true)
  await store.refresh(key)
  const entry = store.entry(key)
  assert.equal(entry.preview, null)
  assert.equal(entry.confirmed, false)
  assert.equal(entry.intent?.label, "Fictional Amex CAD 15.00")
  assert.match(entry.message, /earlier preview and confirmation were discarded/)
  await store.apply(key)
  assert.equal(writes(), 0)
})

test("a stale preview reply cannot restore confirmation after the user cleared or changed the choice", async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  const api = createCurrencyMatchingClient({ fetcher: async path => {
    const url = String(path)
    if (url.includes("/currency-candidates")) return reply(candidates(), url)
    if (url.includes("/native-purchases")) return reply({ state: "all", offset: 0, limit: 20, total: 0, items: [], workspace_id: workspace }, url)
    await gate
    return reply(preview(), url)
  } })
  const store = new CurrencyMatchStore(api, () => workspace)
  await store.open(key)
  store.select(key, store.entry(key).candidates!.items[0], "Fictional Amex CAD 15.00")
  const pending = store.preview(key)
  store.clearSelection(key)
  release()
  await pending
  assert.equal(store.entry(key).preview, null)
  assert.equal(store.entry(key).intent, null)
})

test("a lost reply stays locked, rejects replay, and recovers only from the exact receipt", async () => {
  const { store, writes } = storeFixture({ applyFails: true, operation: "saved" })
  await store.open(key)
  store.select(key, store.entry(key).candidates!.items[0], "Fictional Amex CAD 15.00")
  await store.preview(key); store.confirm(key, true)
  await store.apply(key)
  assert.equal(store.getSnapshot().write?.status, "uncertain")
  assert.equal(ledgerWriteBusy(), true)
  await store.apply(key)
  assert.equal(writes(), 1, "no replay while unknown")
  store.select(key, store.entry(key).candidates!.items[0], "other")
  assert.equal(store.entry(key).intent?.label, "Fictional Amex CAD 15.00", "choice is frozen while locked")
  await store.reconcile()
  assert.equal(store.getSnapshot().write, null)
  assert.equal(ledgerWriteBusy(), false)
  assert.ok(store.entry(key).saved)
})

test("an absent operation releases the lock without claiming success; an unrelated receipt keeps it", async () => {
  const absent = storeFixture({ applyFails: true, operation: "absent" })
  await absent.store.open(key)
  absent.store.select(key, absent.store.entry(key).candidates!.items[0], "Fictional Amex CAD 15.00")
  await absent.store.preview(key); absent.store.confirm(key, true); await absent.store.apply(key)
  await absent.store.reconcile()
  assert.equal(ledgerWriteBusy(), false)
  assert.equal(absent.store.entry(key).saved, null)
  assert.equal(absent.store.entry(key).intent?.label, "Fictional Amex CAD 15.00")
  assert.match(absent.store.entry(key).message, /no record of that operation/)
  const broken = storeFixture({ applyFails: true, operation: "broken" })
  await broken.store.open(key)
  broken.store.select(key, broken.store.entry(key).candidates!.items[0], "Fictional Amex CAD 15.00")
  await broken.store.preview(key); broken.store.confirm(key, true); await broken.store.apply(key)
  await broken.store.reconcile()
  assert.equal(ledgerWriteBusy(), true)
  assert.equal(broken.store.getSnapshot().write?.status, "uncertain")
  const write = broken.store.getSnapshot().write!
  // Clean up the module-level lock for later tests.
  const { releaseLedgerWrite } = await import("../src/lib/state/ledger-write-lock.ts")
  releaseLedgerWrite(write.payload.operation_id)
})

test("a refused confirmation (409) writes nothing, releases the lock and reloads the candidates", async () => {
  let writes = 0
  const api = createCurrencyMatchingClient({ fetcher: async (path) => {
    const url = String(path)
    if (url.includes("/currency-candidates")) return reply(candidates(), url)
    if (url.includes("/native-purchases")) return reply({ state: "all", offset: 0, limit: 20, total: 0, items: [], workspace_id: workspace }, url)
    if (url.endsWith("/preview")) return reply(preview(), url)
    writes++
    return reply({ error: "Matching baseline changed." }, url, 409)
  } })
  const store = new CurrencyMatchStore(api, () => workspace)
  await store.open(key)
  store.select(key, store.entry(key).candidates!.items[0], "Fictional Amex CAD 15.00")
  await store.preview(key); store.confirm(key, true); await store.apply(key)
  assert.equal(writes, 1)
  assert.equal(ledgerWriteBusy(), false)
  assert.equal(store.entry(key).preview, null)
  assert.match(store.entry(key).message, /was not accepted/)
  assert.ok(store.entry(key).intent)
})

test("a preview for another workspace or another charge is rejected by the contract", async () => {
  const wrongWorkspace = createCurrencyMatchingClient({ fetcher: async path => reply(preview({ workspace_id: "other-workspace" }), String(path)) })
  const fields = { group_id: group, event_key: event, source_id: null, transaction_id: 1, include_protected: false }
  assert.equal((await wrongWorkspace.preview(fields, workspace)).status, "uncertain")
  const wrongCharge = createCurrencyMatchingClient({ fetcher: async path => reply(preview({ charge: { ...matchResult().charge, transaction_id: 7 } }), String(path)) })
  assert.equal((await wrongCharge.preview(fields, workspace)).status, "uncertain")
  const blocked = createCurrencyMatchingClient({ fetcher: async path => reply({ ...fields, blocked: true, reason: "Another purchase claims this charge.", workspace_id: workspace }, String(path)) })
  const result = await blocked.preview(fields, workspace)
  assert.deepEqual(result.status === "ok" && "blocked" in result.value ? result.value.reason : "", "Another purchase claims this charge.")
})

test("receipts must repeat the previewed result exactly", async () => {
  const shown = parseMatchPreview(preview())
  const payload = { group_id: group, event_key: event, source_id: null, transaction_id: 1, include_protected: false, preview_token: shown.preview_token, operation_id: "1".repeat(32), confirm: true as const }
  const digest = await payloadHash(payload)
  const receipt = (result: unknown) => parseMatchReceipt({ operation_id: payload.operation_id, kind: "paypal_currency_match", payload_hash: digest, result })
  assert.equal(matchReceiptMatches(receipt(matchResult()), shown, payload, digest), true)
  assert.equal(matchReceiptMatches(receipt(matchResult({ value_difference_minor: 141 })), shown, payload, digest), false)
  assert.equal(matchReceiptMatches(receipt(matchResult()), shown, payload, "0".repeat(64)), false)
})

test("category saves are explicit, locked on loss, and recovered by exact operation", async () => {
  let writes = 0, saved: Record<string, unknown> = {}
  const result = (category: string) => ({ group_id: group, event_key: event, category, irregular: false, group_name: "", manual_override: true, review_version: 2, workspace_id: workspace })
  const api = createCurrencyMatchingClient({ fetcher: async (path, init) => {
    const url = String(path)
    if (url.includes("/operations")) return reply({ status: "saved", workspace_id: workspace,
      receipt: { operation_id: saved.operation_id, kind: "paypal_native_category", payload_hash: await payloadHash(saved), result: result(String(saved.category)) } }, url)
    writes++; saved = JSON.parse(String(init?.body))
    throw new Error("fictional lost reply")
  } })
  const purchase = { group_id: group, event_key: event, date: "2017-01-04", description: "Fictional Cafe", account_id: 1, account_name: "Fictional PayPal wallet", currency: "USD" as const,
    amount_minor: -1000, cad_amount_cents: null, cad_authority: null, valuation_status: "unavailable" as const, transaction_id: null, category: "Uncategorized" as const,
    irregular: false, group_name: "", review_version: 1, manual_override: false, matching_state: "open", matching_needed: true, conditions: ["category_review" as const] }
  let reloaded = ""
  const store = new NativeCategoryStore(api, () => workspace, key => { reloaded = key })
  await store.save(key, purchase)
  assert.equal(writes, 0, "no draft, no write")
  store.edit(key, "Dining")
  await store.save(key, purchase)
  assert.equal(store.getSnapshot().write?.status, "uncertain")
  assert.equal(ledgerWriteBusy(), true)
  await store.save(key, purchase)
  assert.equal(writes, 1)
  await store.reconcile()
  assert.equal(ledgerWriteBusy(), false)
  assert.equal(store.getSnapshot().savedKey, key)
  assert.equal(reloaded, key)
  assert.equal(categoryReceiptMatches({ operation_id: "1".repeat(32), kind: "paypal_native_category", payload_hash: "a".repeat(64), result: { ...result("Dining"), review_version: 2 } } as never,
    { group_id: group, event_key: event, expected_review_version: 1, category: "Dining", irregular: false, group_name: "", operation_id: "1".repeat(32) }, "a".repeat(64), workspace), true)
})
