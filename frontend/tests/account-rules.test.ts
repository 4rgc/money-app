import assert from "node:assert/strict"
import { test } from "node:test"
import { createConversionRulesClient } from "../src/lib/api/conversion-rules-client.ts"
import { parseExpectedCharge, parseRateRefresh, parseRateStatus, parseRule, parseRulesRead, parseRuleSave, percentToNumerator } from "../src/lib/api/conversion-rules.ts"
import { payloadHash } from "../src/lib/api/planning.ts"
import { AccountRulesStore } from "../src/features/account-rules/session-store.ts"
import { describeRule, draftProblem, formatMinor, newDraft, overlapping, parseAmount, rateText } from "../src/features/account-rules/model.ts"

type Json = Record<string, unknown>
function rule(overrides: Json = {}): Json {
  return { rule_id: 1, revision: 1, effective_from: "2017-01-01", effective_to: null, billing_currency: "CAD",
    rate_source: "bank-of-canada", rate_direction: "purchase_to_billing", rate_date_policy: "purchase_date_preceding_business_day",
    fee_percent: "2.5", fee_numerator: 25000, fee_denominator: 1000000, fee_multiplier: "1.025",
    rounding: "half_up", enabled: true, created_at: "2017-01-09 18:00:00", ...overrides }
}
function read(rules: Json[], history: Json[] | null = rules, accountId = 7): Json {
  return { account_id: accountId, account_name: "Fictional Amex", rules, history,
    supported_currencies: ["CAD", "USD", "EUR", "JPY", "GBP"], supported_roundings: ["half_up", "half_even", "down"],
    rate_source: "bank-of-canada", rate_direction: "purchase_to_billing", rate_date_policy: "purchase_date_preceding_business_day" }
}
function status(overrides: Json = {}): Json {
  return { provider: "bank-of-canada", available: true, batch_id: "b".repeat(64), retrieved_at: "2017-01-09T18:00:00+00:00",
    observation_count: 8, first_date: "2017-01-03", last_date: "2017-01-06", history_start: "2017-01-01",
    supported_currencies: ["CAD", "USD"], holidays_available: true, holidays_retrieved_at: "2017-01-09T18:00:00+00:00",
    holiday_count: 2, holiday_first_date: "2017-01-09", holiday_last_date: "2017-01-10", holiday_error: null, ...overrides }
}
const quietHolidays = { refreshed: true, changed: false, error: null, checked_at: "2017-01-10T12:00:00+00:00" }
function json(value: unknown, path: string, init?: ResponseInit) {
  const item = Response.json(value, init)
  Object.defineProperty(item, "url", { value: `http://127.0.0.1${path}` })
  return item
}

test("rule contracts reject inconsistent fee arithmetic, bad dates and unknown enumerations", () => {
  assert.equal(parseRule(rule()).fee_multiplier, "1.025")
  assert.equal(parseRule(rule({ fee_percent: "0", fee_numerator: 0, fee_multiplier: "1" })).fee_numerator, 0)
  for (const bad of [{ fee_multiplier: "1.03" }, { fee_numerator: 25001 }, { fee_percent: "2.50001" }, { effective_to: "2016-12-31" },
    { effective_from: "2017-02-30" }, { billing_currency: "AUD" }, { rounding: "up" }, { rate_source: "other" }, { enabled: 1 }, { revision: 0 }])
    assert.throws(() => parseRule(rule(bad)), JSON.stringify(bad))
  assert.equal(percentToNumerator("100"), 1_000_000)
  for (const text of ["", "100.1", "1e2", "-1", "2.55555", " 2"]) assert.throws(() => percentToNumerator(text), text)
})

test("rule listings must match their history and supported vocabulary", () => {
  assert.equal(parseRulesRead(read([rule({ revision: 2 })], [rule(), rule({ revision: 2 })])).rules.length, 1)
  assert.throws(() => parseRulesRead(read([rule({ revision: 2 })], [rule()])))
  assert.throws(() => parseRulesRead(read([rule()], [rule(), rule({ revision: 2 })])))
  assert.throws(() => parseRulesRead(read([rule(), rule()], null)))
  assert.throws(() => parseRulesRead({ ...read([]), supported_currencies: ["CAD"] }))
})

test("expected charge and rate contracts reject impossible combinations", () => {
  const charge = { status: "available", label: "expected", reason: null, account_id: 7, expected_currency: "CAD", expected_amount_minor: -1720,
    method: "account_rule", rule_id: 1, rule_revision: 1, rate_observation_ids: [1], rate_requested_date: "2017-01-07", rate_date: "2017-01-06",
    used_preceding_business_day: true, rate_numerator: "34", rate_denominator: "25", fee_multiplier: "1.025", fee_applied: true, rounding: "half_up" }
  assert.equal(parseExpectedCharge(charge).expected_amount_minor, -1720)
  for (const bad of [{ expected_amount_minor: null }, { reason: "no_rule" }, { rate_date: "2017-01-08" }, { used_preceding_business_day: true, rate_date: "2017-01-07" }, { method: "guess" }])
    assert.throws(() => parseExpectedCharge({ ...charge, ...bad }), JSON.stringify(bad))
  assert.throws(() => parseExpectedCharge({ ...charge, status: "unavailable" }))
  assert.equal(parseExpectedCharge({ ...charge, status: "unavailable", reason: "rate_no_cache", expected_amount_minor: null, method: null }).status, "unavailable")
  assert.equal(parseRateStatus(status()).observation_count, 8)
  assert.throws(() => parseRateStatus(status({ available: true, batch_id: null })))
  assert.throws(() => parseRateStatus(status({ available: false })))
  assert.equal(parseRateStatus(status({ holidays_available: false, holidays_retrieved_at: null, holiday_count: 0,
    holiday_first_date: null, holiday_last_date: null, holiday_error: "Bank of Canada holidays could not be refreshed." })).holidays_available, false)
  for (const bad of [{ holidays_available: false }, { holiday_count: 0 }, { holiday_first_date: null }, { holiday_first_date: "2017-01-11" },
    { holiday_last_date: "bad" }, { holiday_count: -1 }, { holidays_retrieved_at: null }])
    assert.throws(() => parseRateStatus(status(bad)), JSON.stringify(bad))
  assert.throws(() => parseRateStatus(status({ first_date: "2017-01-07" })))
  const holidays = { refreshed: true, changed: false, error: null, checked_at: "2017-01-09T18:00:00+00:00" }
  const failed = { refreshed: false, changed: false, error: "Public exchange rates could not be refreshed. Cached data was retained.", checked_at: null, holidays, cache: status() }
  assert.equal(parseRateRefresh(failed).refreshed, false)
  assert.throws(() => parseRateRefresh({ ...failed, error: null }))
  assert.throws(() => parseRateRefresh({ ...failed, changed: true }))
  assert.throws(() => parseRateRefresh({ ...failed, refreshed: true, checked_at: null }))
  const feedFailed = { refreshed: false, changed: false, error: "Bank of Canada holidays could not be refreshed.", checked_at: null }
  const mixed = { refreshed: true, changed: true, error: null, checked_at: "2017-01-09T18:00:00+00:00", holidays: feedFailed,
    cache: status({ holiday_error: feedFailed.error }) }
  assert.equal(parseRateRefresh(mixed).holidays.refreshed, false)
  assert.throws(() => parseRateRefresh({ ...mixed, cache: status() }))
  assert.throws(() => parseRateRefresh({ ...mixed, holidays: { ...feedFailed, changed: true } }))
  assert.throws(() => parseRateRefresh({ ...mixed, holidays: undefined }))
})

test("save responses must echo the submitted rule and its receipt hash", async () => {
  const payload = { account_id: 7, rule_id: null, expected_revision: 0, operation_id: "a".repeat(32), effective_from: "2017-01-01",
    effective_to: null, billing_currency: "CAD" as const, fee_percent: "2.5", rounding: "half_up" as const, enabled: true }
  const hash = await payloadHash(payload)
  const body = (extra: Json = {}, receiptHash = hash) => ({ result: rule(extra), receipt: { operation_id: payload.operation_id, kind: "conversion_rule", payload_hash: receiptHash, result: rule(extra) } })
  const send = (value: unknown) => createConversionRulesClient({ fetcher: async path => json(value, String(path)) }).saveRule(payload)
  assert.equal((await send(body())).status, "ok")
  assert.equal((await send(body({ fee_percent: "3", fee_numerator: 30000, fee_multiplier: "1.03" }))).status, "uncertain")
  assert.equal((await send(body({}, "c".repeat(64)))).status, "uncertain")
  assert.equal((await send(body({ revision: 2 }))).status, "uncertain")
  assert.throws(() => parseRuleSave({ result: rule(), receipt: { ...body().receipt, result: rule({ rounding: "down" }) } }))
})

test("plain-language helpers use exact minor units and name the account", () => {
  assert.equal(parseAmount("12.34", "USD"), 1234)
  assert.equal(parseAmount("1500", "JPY"), 1500)
  for (const [text, code] of [["12.345", "USD"], ["1.5", "JPY"], ["0", "USD"], ["-1", "USD"], ["1e3", "USD"], ["", "CAD"]] as const)
    assert.equal(parseAmount(text, code), null, text)
  assert.equal(formatMinor(-1720, "CAD"), "CAD 17.20")
  assert.equal(formatMinor(123456789, "JPY"), "JPY 123,456,789")
  assert.equal(rateText("34", "25"), "1.36")
  assert.equal(rateText("91", "10000"), "0.0091")
  assert.equal(describeRule("Fictional Amex", { effective_from: "2017-01-01", effective_to: null, billing_currency: "CAD", fee_percent: "2.5", rounding: "half_up", enabled: true }),
    "Fictional Amex bills purchases in other currencies in CAD, using the Bank of Canada rate for the purchase date plus a 2.5% fee, rounded half up. Purchases already in CAD are not converted.")
  assert.match(draftProblem(newDraft()) ?? "", /first day/)
  assert.match(draftProblem({ ...newDraft(), effective_from: "2017-01-01" }) ?? "", /fee/)
  assert.match(draftProblem({ ...newDraft(), effective_from: "2017-01-01", fee_percent: "1e1" }) ?? "", /0 to 100/)
  assert.equal(draftProblem({ ...newDraft(), effective_from: "2017-01-01", fee_percent: "0" }), null)
  const existing = parseRulesRead(read([rule()])).rules
  assert.equal(overlapping(existing, { ...newDraft(), effective_from: "2018-01-01" })?.rule_id, 1)
  assert.equal(overlapping(existing, { ...newDraft(), effective_from: "2018-01-01", enabled: false }), undefined)
  assert.equal(overlapping(existing, { ...newDraft(), ruleId: 1, effective_from: "2018-01-01" }), undefined)
})

function server() {
  const saved: Json[][] = [[]]
  let ruleList: Json[] = []
  let history: Json[] = []
  const receipts = new Map<string, Json>()
  const log: string[] = []
  const behaviour = { save: "ok" as "ok" | "lost" | "lost-saved" | "conflict" | "reject", refresh: "ok" as "ok" | "fail" | "down", rules: "ok" as "ok" | "down", rates: status() as Json, expected: "available" as "available" | "no_rule" }
  const fetcher = (async (path: string, options?: RequestInit) => {
    const url = String(path)
    log.push(`${options?.method ?? "GET"} ${url}`)
    if (url.startsWith("/api/accounts/conversion-rules?")) {
      if (behaviour.rules === "down") return json({ error: "down" }, url, { status: 500 })
      return json(read(ruleList, history), url)
    }
    if (url === "/api/accounts/conversion-rules") {
      const body = JSON.parse(String(options?.body)) as Json
      if (behaviour.save === "reject") return json({ error: "no" }, url, { status: 400 })
      if (behaviour.save === "conflict") return json({ error: "changed" }, url, { status: 409 })
      const next = rule({ rule_id: body.rule_id ?? 1, revision: Number(body.expected_revision) + 1, effective_from: body.effective_from,
        effective_to: body.effective_to, billing_currency: body.billing_currency, fee_percent: body.fee_percent,
        fee_numerator: percentToNumerator(String(body.fee_percent)), fee_multiplier: String(1 + percentToNumerator(String(body.fee_percent)) / 1_000_000),
        rounding: body.rounding, enabled: body.enabled })
      if (behaviour.save !== "lost") {
        ruleList = [next]; history = [...history, next]
        receipts.set(String(body.operation_id), { operation_id: body.operation_id, kind: "conversion_rule", payload_hash: await payloadHash(body), result: next })
      }
      if (behaviour.save === "lost" || behaviour.save === "lost-saved") throw new Error("lost reply")
      return json({ result: next, receipt: receipts.get(String(body.operation_id)) }, url)
    }
    if (url.startsWith("/api/planning/operations?")) {
      const receipt = receipts.get(url.split("=")[1])
      return json(receipt ? { status: "saved", receipt } : { status: "absent", receipt: null }, url)
    }
    if (url.startsWith("/api/accounts/expected-charge?")) {
      return json(behaviour.expected === "available"
        ? { status: "available", label: "expected", reason: null, account_id: 7, expected_currency: "CAD", expected_amount_minor: -1720, method: "account_rule",
          rule_id: 1, rule_revision: 1, rate_observation_ids: [1], rate_requested_date: "2017-01-07", rate_date: "2017-01-06", used_preceding_business_day: true,
          rate_numerator: "34", rate_denominator: "25", fee_multiplier: "1.025", fee_applied: true, rounding: "half_up" }
        : { status: "unavailable", label: "expected", reason: "no_rule", account_id: 7, expected_currency: null, expected_amount_minor: null, method: null,
          rule_id: null, rule_revision: null, rate_observation_ids: [], rate_requested_date: null, rate_date: null, used_preceding_business_day: false,
          rate_numerator: null, rate_denominator: null, fee_multiplier: null, fee_applied: false, rounding: null }, url)
    }
    if (url === "/api/exchange-rates/status") return json(behaviour.rates, url)
    if (url === "/api/exchange-rates/refresh") {
      if (behaviour.refresh === "down") throw new Error("offline")
      if (behaviour.refresh === "fail") return json({ refreshed: false, changed: false, error: "Public exchange rates could not be refreshed. Cached data was retained.", checked_at: null, holidays: quietHolidays, cache: behaviour.rates }, url)
      behaviour.rates = status({ last_date: "2017-01-09" })
      return json({ refreshed: true, changed: true, error: null, checked_at: "2017-01-10T12:00:00+00:00", holidays: quietHolidays, cache: behaviour.rates }, url)
    }
    throw new Error(`unexpected ${url}`)
  }) as typeof fetch
  const store = new AccountRulesStore(createConversionRulesClient({ fetcher }))
  return { store, behaviour, log, saved, setRules(next: Json[], past = next) { ruleList = next; history = past }, receipts }
}
async function ready(fixture = server()) {
  await fixture.store.selectAccount(7)
  return fixture
}
function fill(store: AccountRulesStore, fee = "2.5", from = "2017-01-01") {
  store.setField({ effective_from: from, fee_percent: fee })
}

test("a new rule is saved only after explicit Save, then reloads the saved list", async () => {
  const { store, log } = await ready()
  store.startNew(); fill(store)
  assert.equal(log.some(entry => entry.startsWith("POST")), false)
  await store.save()
  const state = store.getSnapshot()
  assert.equal(state.read?.rules.length, 1)
  assert.equal(state.drafts[7], undefined)
  assert.match(state.notice, /Saved rule for Fictional Amex, 2017-01-01 onward\./)
  assert.equal(log.filter(entry => entry.startsWith("POST /api/accounts")).length, 1)
})

test("drafts survive switching away, reloads and failed loads, and one account's draft never leaks to another", async () => {
  const fixture = await ready()
  const { store } = fixture
  store.startNew(); fill(store, "3")
  fixture.behaviour.rules = "down"
  await store.loadRules()
  assert.match(store.getSnapshot().error, /unsaved edits are still here/)
  assert.equal(store.getSnapshot().drafts[7]?.fee_percent, "3")
  fixture.behaviour.rules = "ok"
  await store.selectAccount(8)
  assert.equal(store.getSnapshot().drafts[8], undefined)
  await store.selectAccount(7)
  assert.equal(store.getSnapshot().drafts[7]?.fee_percent, "3")
})

test("validation problems send nothing and an overlapping enabled rule is caught before and after the server", async () => {
  const fixture = server(); fixture.setRules([rule() as Json])
  const { store, log } = await ready(fixture)
  store.startNew()
  await store.save()
  assert.equal(store.getSnapshot().problemShown, true)
  fill(store, "2.5", "2018-01-01")
  await store.save()
  assert.equal(store.getSnapshot().conflict?.kind, "overlap")
  assert.equal(log.some(entry => entry.startsWith("POST")), false)
  store.setField({ enabled: false })
  assert.equal(store.getSnapshot().conflict, null)
})

test("a stale save keeps the draft, shows the newer revision and requires an explicit choice", async () => {
  const fixture = server(); fixture.setRules([rule()])
  const { store } = await ready(fixture)
  store.startEdit(1)
  store.setField({ fee_percent: "3" })
  fixture.setRules([rule({ revision: 2, fee_percent: "1", fee_numerator: 10000, fee_multiplier: "1.01" })], [rule(), rule({ revision: 2, fee_percent: "1", fee_numerator: 10000, fee_multiplier: "1.01" })])
  fixture.behaviour.save = "conflict"
  await store.save()
  let state = store.getSnapshot()
  assert.equal(state.conflict?.kind, "stale")
  assert.equal(state.drafts[7]?.fee_percent, "3")
  assert.equal(state.drafts[7]?.baseRevision, 1)
  assert.equal(state.save, null)
  await store.save()
  assert.equal(fixture.log.filter(entry => entry.startsWith("POST /api/accounts/conversion-rules")).length, 1, "blocked until chosen")
  fixture.behaviour.save = "ok"
  store.keepEditsOnSaved()
  assert.equal(store.getSnapshot().drafts[7]?.baseRevision, 2)
  await store.save()
  state = store.getSnapshot()
  assert.equal(state.read?.rules[0].revision, 3)
  assert.equal(state.read?.rules[0].fee_percent, "3")
})

test("choosing the newer saved revision replaces the edits; an untouched draft follows a reload silently", async () => {
  const fixture = server(); fixture.setRules([rule()])
  const { store } = await ready(fixture)
  const newer = rule({ revision: 2, fee_percent: "1", fee_numerator: 10000, fee_multiplier: "1.01" })
  store.startEdit(1)
  fixture.setRules([newer], [rule(), newer])
  await store.loadRules()
  assert.equal(store.getSnapshot().conflict, null)
  assert.equal(store.getSnapshot().drafts[7]?.fee_percent, "1")
  assert.equal(store.getSnapshot().drafts[7]?.baseRevision, 2)
  store.setField({ fee_percent: "4" })
  const newest = rule({ revision: 3, fee_percent: "5", fee_numerator: 50000, fee_multiplier: "1.05" })
  fixture.setRules([newest], [rule(), newer, newest])
  await store.loadRules()
  assert.equal(store.getSnapshot().conflict?.kind, "stale")
  store.useSavedInstead()
  assert.equal(store.getSnapshot().drafts[7]?.fee_percent, "5")
  assert.equal(store.getSnapshot().conflict, null)
})

test("a server-side overlap from a race is reported with the other rule's dates", async () => {
  const fixture = server()
  const { store } = await ready(fixture)
  store.startNew(); fill(store)
  fixture.behaviour.save = "conflict"
  fixture.setRules([rule({ rule_id: 2, effective_from: "2016-06-01", effective_to: "2017-03-01" })])
  await store.save()
  const conflict = store.getSnapshot().conflict
  assert.equal(conflict?.kind, "overlap")
  assert.equal(conflict?.kind === "overlap" && conflict.other.rule_id, 2)
  assert.equal(store.getSnapshot().drafts[7]?.fee_percent, "2.5")
})

test("a lost reply locks the form, then recovery finds the saved receipt without a second write", async () => {
  const fixture = server()
  const { store } = await ready(fixture)
  store.startNew(); fill(store)
  fixture.behaviour.save = "lost-saved"
  await store.save()
  assert.equal(store.getSnapshot().save?.phase, "uncertain")
  store.setField({ fee_percent: "9" })
  assert.equal(store.getSnapshot().drafts[7]?.fee_percent, "2.5", "locked")
  await store.selectAccount(8)
  assert.equal(store.getSnapshot().accountId, 7, "account switch locked")
  await store.checkSave()
  assert.equal(store.getSnapshot().save, null)
  assert.match(store.getSnapshot().notice, /Confirmed saved rule/)
  assert.equal(fixture.log.filter(entry => entry.startsWith("POST /api/accounts/conversion-rules")).length, 1)
})

test("a lost reply with no receipt offers the same operation again and a repeated 409 recovers by receipt", async () => {
  const fixture = server()
  const { store } = await ready(fixture)
  store.startNew(); fill(store)
  fixture.behaviour.save = "lost"
  await store.save()
  const operation = store.getSnapshot().save!.payload.operation_id
  await store.checkSave()
  assert.equal(store.getSnapshot().save?.phase, "absent")
  fixture.behaviour.save = "ok"
  await store.retrySave()
  assert.equal(store.getSnapshot().save, null)
  assert.ok(fixture.receipts.has(operation), "the retry reused the first operation id")
  assert.equal(store.getSnapshot().read?.rules.length, 1)
})

test("a 409 for an operation that already saved is treated as saved", async () => {
  const fixture = server()
  const { store } = await ready(fixture)
  store.startNew(); fill(store)
  fixture.behaviour.save = "lost-saved"
  await store.save()
  fixture.behaviour.save = "conflict"
  await store.checkSave()
  assert.equal(store.getSnapshot().save, null)
  assert.equal(store.getSnapshot().read?.rules.length, 1)
})

test("a rejected save unlocks the form and keeps the draft", async () => {
  const fixture = server()
  const { store } = await ready(fixture)
  store.startNew(); fill(store)
  fixture.behaviour.save = "reject"
  await store.save()
  assert.equal(store.getSnapshot().save, null)
  assert.match(store.getSnapshot().error, /rejected/)
  assert.equal(store.getSnapshot().drafts[7]?.fee_percent, "2.5")
})

test("expected-charge answers never outlive a changed input, a saved rule or a rate refresh", async () => {
  const fixture = server(); fixture.setRules([rule()])
  const { store } = await ready(fixture)
  store.setCalc({ date: "2017-01-07", amount: "12.34" })
  await store.calculate()
  assert.equal(store.getSnapshot().calc.phase, "ready")
  assert.equal(fixture.log.at(-1), "GET /api/accounts/expected-charge?account_id=7&date=2017-01-07&currency=USD&amount_minor=-1234&precision=2")
  store.setCalc({ amount: "12.35" })
  assert.equal(store.getSnapshot().calc.result, null)
  await store.calculate()
  await store.refreshRates()
  assert.equal(store.getSnapshot().calc.result, null)
  store.setCalc({ amount: "abc" })
  await store.calculate()
  assert.match(store.getSnapshot().calc.message, /purchase amount/)
})

test("an in-flight calculation is discarded when the inputs change", async () => {
  const fixture = server(); fixture.setRules([rule()])
  const { store } = await ready(fixture)
  store.setCalc({ date: "2017-01-07", amount: "12.34" })
  const pending = store.calculate()
  store.setCalc({ amount: "20" })
  await pending
  assert.equal(store.getSnapshot().calc.result, null)
  assert.equal(store.getSnapshot().calc.phase, "idle")
})

test("refresh failure keeps the cached status visible and offers another try; success replaces it", async () => {
  const fixture = server()
  const { store } = fixture
  await store.loadRates()
  assert.equal(store.getSnapshot().rates.status?.last_date, "2017-01-06")
  fixture.behaviour.refresh = "fail"
  await store.refreshRates()
  let rates = store.getSnapshot().rates
  assert.match(rates.failure, /Cached data was retained/)
  assert.equal(rates.status?.last_date, "2017-01-06")
  assert.equal(rates.refreshing, false)
  fixture.behaviour.refresh = "down"
  await store.refreshRates()
  rates = store.getSnapshot().rates
  assert.match(rates.failure, /did not answer/)
  fixture.behaviour.refresh = "ok"
  await store.refreshRates()
  rates = store.getSnapshot().rates
  assert.equal(rates.failure, "")
  assert.equal(rates.status?.last_date, "2017-01-09")
  assert.deepEqual(rates.lastRefresh, { changed: true, checked_at: "2017-01-10T12:00:00+00:00" })
})

test("only one refresh runs at a time", async () => {
  const fixture = server()
  await Promise.all([fixture.store.refreshRates(), fixture.store.refreshRates()])
  assert.equal(fixture.log.filter(entry => entry.startsWith("POST /api/exchange-rates/refresh")).length, 1)
})

test("account rules never touch browser storage", async () => {
  const touched: string[] = []
  const trap = new Proxy({}, { get: (_, key) => { touched.push(String(key)); return () => null } })
  Object.assign(globalThis, { localStorage: trap, sessionStorage: trap, indexedDB: trap })
  const fixture = await ready()
  fixture.store.startNew(); fill(fixture.store)
  await fixture.store.save()
  await fixture.store.refreshRates()
  assert.deepEqual(touched, [])
  delete (globalThis as Record<string, unknown>).localStorage
  delete (globalThis as Record<string, unknown>).sessionStorage
  delete (globalThis as Record<string, unknown>).indexedDB
})
