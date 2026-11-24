import assert from "node:assert/strict"
import { test } from "node:test"
import { MerchantReviewSession } from "../src/features/merchant-review/session-store.ts"
import { recoveryMatches, type MerchantApi, type Write } from "../src/features/merchant-review/model.ts"
import type { MerchantOptions, MerchantReviewGroup, MerchantReviewInfo } from "../src/lib/api/merchant-review.ts"
import type { ApiResult } from "../src/lib/api/transport.ts"

const group: MerchantReviewGroup = {
  id: "fictional-a", country: "CA", description: "Fictional billing", location: "Fictional Town",
  occurrences: 2, revision: 0, status: "pending", confirmed_occurrences: 0,
  merchant_name: "", merchant_group_display_name: "", evidence: [],
}
const info: MerchantReviewInfo = {
  setup: { configured: true, source_loaded: true, workspace_ready: true },
  index_status: { available: true }, counts: { pending: 1 }, evidence_counts: { pending: 2 },
  country_counts: {}, known_unlinked: { groups: 0, evidence: 0 }, merchant_groups: [],
}
const options: MerchantOptions = {
  id: group.id, revision: 0, snapshot: "a".repeat(64), index_status: { available: true },
  merchant_groups: [], candidates: [{
    id: "overture:fictional-1", canonical_name: "Fictional Shop", alias: "Fictional Shop",
    alias_type: "primary", country: "CA", locality: "Fictional Town", address_freeform: null,
    brand_id: null, basic_category: null, retrieval_features: null,
  }],
}
const ok = <T>(value: T): ApiResult<T> => ({ status: "ok", value })
function api(overrides: Partial<MerchantApi> = {}): MerchantApi {
  return {
    merchantReviewInfo: async () => ok(info),
    merchantReviewGroups: async () => ok({ groups: [group], total: 1, offset: 0, limit: 20 }),
    merchantOptions: async () => ok(options),
    decideMerchant: async () => ok({ revision: 1, status: "confirmed", merchant_id: options.candidates[0].id }),
    exportMerchantReview: async () => ok({ csv: "fictional" }), ...overrides,
  }
}
function gate<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

test("options are lazy and confirmation requires explicit candidate; JSON binds revision/snapshot/search", async () => {
  let optionCalls = 0
  const writes: unknown[] = []
  const session = new MerchantReviewSession(api({
    merchantOptions: async () => { optionCalls++; return ok(options) },
    decideMerchant: async payload => { writes.push(payload); return ok({ revision: 1, status: "confirmed", merchant_id: options.candidates[0].id }) },
  }))
  await session.load()
  assert.equal(optionCalls, 0)
  await session.decide("confirm_candidate")
  assert.equal(writes.length, 0)
  session.edit({ search: "Fictional Shop" })
  await session.loadOptions()
  assert.equal(session.draft().candidate, "")
  session.edit({ candidate: options.candidates[0].id })
  await session.decide("confirm_candidate")
  assert.deepEqual(writes[0], {
    group_id: group.id, expected_revision: 0, action: "confirm_candidate",
    candidate_id: options.candidates[0].id, snapshot: options.snapshot,
    search: "Fictional Shop", acknowledge_replacement: false,
  })
})

test("a schema-valid reply for another revision or candidate cannot acknowledge the submitted identity", async () => {
  for (const reply of [
    { revision: 0, status: "confirmed" as const, merchant_id: options.candidates[0].id },
    { revision: 1, status: "confirmed" as const, merchant_id: "overture:another-fictional-identity" },
  ]) {
    const session = new MerchantReviewSession(api({ decideMerchant: async () => ok(reply) }))
    await session.load()
    await session.loadOptions()
    session.edit({ candidate: options.candidates[0].id })
    await session.decide("confirm_candidate")
    assert.equal(session.getSnapshot().write?.status, "uncertain")
    assert.match(session.getSnapshot().message, /Save outcome unknown/)
  }
})

test("conflict clears candidate and acknowledgement but retains typed name/search", async () => {
  const session = new MerchantReviewSession(api({
    decideMerchant: async () => ({ status: "conflict", message: "fictional conflict" }),
  }))
  await session.load()
  session.edit({ name: "Typed fictional name", search: "Fictional Shop" })
  await session.loadOptions()
  session.edit({ candidate: options.candidates[0].id, acknowledged: true })
  await session.decide("confirm_candidate")
  assert.equal(session.draft().name, "Typed fictional name")
  assert.equal(session.draft().search, "Fictional Shop")
  assert.equal(session.draft().candidate, "")
  assert.equal(session.draft().acknowledged, false)
  assert.equal(session.getSnapshot().options, null)
})

test("replacement acknowledgement gates all three actions and edits revoke consent", async () => {
  let writes = 0
  const session = new MerchantReviewSession(api({
    merchantReviewGroups: async () => ok({ groups: [{ ...group, confirmed_occurrences: 1 }], total: 1, offset: 0, limit: 20 }),
    decideMerchant: async () => { writes++; return ok({ revision: 1, status: "uncertain" }) },
  }))
  await session.load()
  session.edit({ name: "Fictional name" })
  await session.loadOptions()
  session.edit({ candidate: options.candidates[0].id })
  for (const action of ["confirm_candidate", "missing_merchant", "uncertain"] as const) await session.decide(action)
  assert.equal(writes, 0)
  session.edit({ acknowledged: true })
  session.edit({ search: "new query" })
  assert.equal(session.draft().acknowledged, false)
  session.edit({ acknowledged: true })
  await session.decide("uncertain")
  assert.equal(writes, 1)
})

test("pending write freezes edits/filters/options and survives route-style loads", async () => {
  const pending = gate<ApiResult<{ revision: number; status: "uncertain" }>>()
  let writes = 0
  const session = new MerchantReviewSession(api({
    decideMerchant: () => { writes++; return pending.promise },
  }))
  await session.load()
  session.edit({ name: "Submitted fictional name", search: "Fictional" })
  const saving = session.decide("missing_merchant")
  session.edit({ name: "Changed" })
  session.filter("confirmed", "JP")
  session.select("other")
  await session.load()
  await session.decide("uncertain")
  assert.equal(session.draft().name, "Submitted fictional name")
  assert.equal(session.getSnapshot().status, "pending")
  assert.equal(writes, 1)
  pending.resolve(ok({ revision: 1, status: "uncertain" }))
  await saving
})

test("older search/group/filter responses cannot replace newer state", async () => {
  const delayedOptions = gate<ApiResult<MerchantOptions>>()
  const session = new MerchantReviewSession(api({ merchantOptions: () => delayedOptions.promise }))
  await session.load()
  const loading = session.loadOptions()
  session.edit({ search: "New fictional query" })
  delayedOptions.resolve(ok(options))
  await loading
  assert.equal(session.getSnapshot().options, null)
  assert.equal(session.draft().search, "New fictional query")

  const delayedGroups = gate<Awaited<ReturnType<MerchantApi["merchantReviewGroups"]>>>()
  let calls = 0
  const filtering = new MerchantReviewSession(api({
    merchantReviewGroups: () => ++calls === 1 ? delayedGroups.promise
      : Promise.resolve(ok({ groups: [{ ...group, id: "new", country: "JP" }], total: 1, offset: 0, limit: 20 })),
  }))
  const first = filtering.load()
  filtering.filter("all", "JP")
  await new Promise(resolve => setImmediate(resolve))
  delayedGroups.resolve(ok({ groups: [group], total: 1, offset: 0, limit: 20 }))
  await first
  assert.equal(filtering.getSnapshot().groups[0].id, "new")
})

test("unconfigured setup clears drafts; absent index still supports known-name and uncertain decisions", async () => {
  let configured = true
  const payloads: unknown[] = []
  const session = new MerchantReviewSession(api({
    merchantReviewInfo: async () => ok(configured ? { ...info, index_status: { available: false } }
      : { setup: { configured: false }, index_status: { available: false } }),
    decideMerchant: async payload => { payloads.push(payload); return ok({ revision: 1, status: "uncertain", reason: payload.action === "missing_merchant" ? "known_merchant_unlinked" : undefined }) },
  }))
  await session.load()
  session.edit({ name: "Known fictional merchant" })
  await session.decide("missing_merchant")
  assert.equal((payloads[0] as { action: string }).action, "missing_merchant")
  await session.decide("uncertain")
  assert.equal(payloads.length, 2)
  session.edit({ name: "draft" })
  configured = false
  await session.load()
  assert.deepEqual(session.getSnapshot().drafts, {})
})

test("uncertain identity write stays locked even when revision/status look successful; no blind replay", async () => {
  let writes = 0
  let current = group
  const session = new MerchantReviewSession(api({
    merchantReviewGroups: async () => ok({ groups: [current], total: 1, offset: 0, limit: 20 }),
    merchantOptions: async () => ok({ ...options, revision: current.revision }),
    decideMerchant: async () => { writes++; return { status: "uncertain", message: "lost response" } },
  }))
  await session.load()
  await session.loadOptions()
  session.edit({ candidate: options.candidates[0].id })
  await session.decide("confirm_candidate")
  current = { ...group, revision: 1, status: "confirmed", confirmed_occurrences: 2, merchant_name: "Fictional Shop" }
  await session.recover()
  await session.decide("confirm_candidate")
  assert.equal(writes, 1)
  assert.equal(session.getSnapshot().write?.status, "uncertain")
  assert.match(session.getSnapshot().message, /stays locked/)
})

test("uncertain known-name write reconciles only reliable matching actual group/options state", async () => {
  let current = group
  let writes = 0
  const session = new MerchantReviewSession(api({
    merchantReviewGroups: async () => ok({ groups: [current], total: 1, offset: 0, limit: 20 }),
    merchantOptions: async () => ok({ ...options, revision: current.revision }),
    decideMerchant: async () => { writes++; return { status: "uncertain", message: "lost response" } },
  }))
  await session.load()
  session.edit({ name: "Fictional name" })
  await session.decide("missing_merchant")
  current = { ...group, revision: 1, status: "uncertain", merchant_name: "Fictional name", merchant_group_display_name: "Fictional name" }
  await session.recover()
  assert.equal(session.getSnapshot().write, null)
  assert.equal(writes, 1)
})

test("recovery semantics do not invent unavailable identity details or accept newer revisions", () => {
  const write: Write = { id: group.id, action: "missing_merchant", revision: 0, name: "Fictional", group: "", status: "uncertain" }
  const matching = { ...group, revision: 1, status: "uncertain" as const, merchant_name: "Fictional", merchant_group_display_name: "Fictional" }
  assert.equal(recoveryMatches(write, matching), true)
  assert.equal(recoveryMatches({ ...write, group: "known:fictional" }, matching), false)
  assert.equal(recoveryMatches(write, { ...matching, revision: 2 }), false)
  assert.equal(recoveryMatches(write, { ...matching, merchant_name: "" }), false)
  assert.equal(recoveryMatches({ ...write, action: "confirm_candidate" }, matching), false)
})
