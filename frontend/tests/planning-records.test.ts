import assert from "node:assert/strict"
import { test } from "node:test"
import { createPlanningRecordsClient } from "../src/lib/api/planning-records-client.ts"
import { createPlanningClient } from "../src/lib/api/planning-client.ts"
import { parseGroup, parseReimbursements, type GroupPayload, type ReimbursementPayload } from "../src/lib/api/planning-records.ts"
import { payloadHash } from "../src/lib/api/planning.ts"
import { GroupsSessionStore } from "../src/features/budgets/groups-store.ts"
import { AllocationsSessionStore } from "../src/features/transactions/allocations-store.ts"
import { ledgerWriteBusy } from "../src/lib/state/ledger-write-lock.ts"
import type { ApiResult } from "../src/lib/api/transport.ts"

const group = { id: 1, name: "Fictional trip", start_year: 2027, planned_cents: 100, complete: false, revision: 1 }
const reimbursement = () => parseReimbursements({ reimbursements: [],
  incoming_transaction: { id: 2, date: "2027-02-01", amount_cents: 150, kind: "expense", category: "Other", irregular: false, group_name: "", review_version: 1 },
  candidates: [{ id: 1, date: "2027-01-01", description: "Fictional original", account: "Fictional card",
    amount_cents: -200, available_cents: 200, category: "Dining", irregular: false, group_name: "", review_version: 3, reason: "Earlier eligible expense, not a match." }], candidate_total: 1 })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { resolve, promise }
}
function fixture() {
  const api: ReturnType<typeof createPlanningRecordsClient> = {
    groups: async () => ({ status: "ok", value: [group] }),
    reimbursements: async () => ({ status: "ok", value: reimbursement() }),
    saveGroup: async payload => {
      const result = { id: payload.id ?? 2, name: payload.name, start_year: payload.start_year, planned_cents: payload.planned_cents, complete: payload.complete, revision: payload.expected_revision + 1 }
      return { status: "ok", value: { result, receipt: { operation_id: payload.operation_id, kind: "group", payload_hash: await payloadHash(payload), result } } }
    },
    saveReimbursement: async payload => {
      const result = { incoming_transaction_id: payload.incoming_transaction_id, revision: payload.expected_revision + 1, review_version: payload.expected_review_version + 1,
        remainder_kind: payload.remainder_kind, allocations: payload.allocations.map(({ expense_transaction_id, amount_cents }) => ({ expense_transaction_id, amount_cents })) }
      return { status: "ok", value: { result, receipt: { operation_id: payload.operation_id, kind: "reimbursement", payload_hash: await payloadHash(payload), result } } }
    },
  }
  const planning = createPlanningClient()
  return { api, planning }
}
test("irregular plans preserve completion, exact cents and raw-label identity", () => {
  assert.deepEqual(parseGroup(group), group)
  assert.throws(() => parseGroup({ ...group, planned_cents: -1 }))
  assert.throws(() => parseGroup({ ...group, complete: "true" }))
})
test("group save serializes duplicate activation and preserves later draft edits", async () => {
  const { api, planning } = fixture(), store = new GroupsSessionStore(api, planning)
  await store.load(); store.select(group); store.edit({ amount: "2.00", complete: true })
  const pending = deferred<Awaited<ReturnType<typeof api.saveGroup>>>()
  let submitted!: GroupPayload, calls = 0
  const save = api.saveGroup
  api.saveGroup = payload => { submitted = payload; calls++; return pending.promise }
  const saving = store.save()
  await store.save()
  store.edit({ amount: "3.00" })
  pending.resolve(await save(submitted)); await saving
  assert.equal(calls, 1)
  assert.equal(submitted.complete, true)
  assert.equal(submitted.planned_cents, 200)
  assert.equal(store.getSnapshot().drafts["1"].amount, "3.00")
  assert.equal(store.getSnapshot().drafts["1"].revision, 2)
})
test("group conflict keeps its draft, and unknown saves require exact receipts rather than values", async () => {
  const { api, planning } = fixture(), store = new GroupsSessionStore(api, planning)
  await store.load(); store.select(group); store.edit({ amount: "2.00" })
  api.saveGroup = async () => ({ status: "conflict", message: "changed" })
  await store.save()
  assert.equal(store.getSnapshot().conflict, true)
  assert.equal(store.getSnapshot().drafts["1"].amount, "2.00")
  api.groups = async () => ({ status: "ok", value: [{ ...group, revision: 2 }] })
  await store.load(); store.rebase(true)
  let submitted!: GroupPayload
  api.saveGroup = async payload => { submitted = payload; return { status: "uncertain", message: "lost reply" } }
  await store.save()
  planning.operation = async () => ({ status: "ok", value: { status: "saved", receipt: {
    operation_id: submitted.operation_id, kind: "group", payload_hash: "f".repeat(64), result: { ...group, revision: 3 },
  } } })
  await store.reconcile()
  assert.equal(store.getSnapshot().write?.status, "uncertain")
  planning.operation = async () => ({ status: "ok", value: { status: "saved", receipt: {
    operation_id: submitted.operation_id, kind: "group", payload_hash: await payloadHash(submitted), result: { ...group, planned_cents: 200, revision: 3 },
  } } })
  await store.reconcile()
  assert.equal(store.getSnapshot().write, null)
})
test("allocation edits stay source-keyed and late reads cannot overwrite current baselines", async () => {
  const { api, planning } = fixture(), store = new AllocationsSessionStore(api, planning)
  await store.load(2)
  store.edit(2, { "1": "1.00" }, "expense")
  const pending = deferred<ApiResult<ReturnType<typeof reimbursement>>>()
  api.reimbursements = () => pending.promise
  const first = store.load(2)
  api.reimbursements = async () => ({ status: "ok", value: { ...reimbursement(), incoming_transaction: { ...reimbursement().incoming_transaction!, review_version: 4 } } })
  await store.load(2)
  pending.resolve({ status: "ok", value: reimbursement() }); await first
  assert.equal(store.entry(2).loaded?.incoming_transaction?.review_version, 4)
  assert.equal(store.entry(2).draft?.amounts["1"], "1.00")
  assert.equal(store.entry(2).conflict, true)
})
test("allocation save carries exact source/original revisions and preserves later edits", async () => {
  const { api, planning } = fixture(), store = new AllocationsSessionStore(api, planning)
  await store.load(2); store.edit(2, { "1": "1.00" }, "expense")
  const pending = deferred<Awaited<ReturnType<typeof api.saveReimbursement>>>()
  let submitted!: ReimbursementPayload, calls = 0
  const save = api.saveReimbursement
  api.saveReimbursement = payload => { submitted = payload; calls++; return pending.promise }
  const saving = store.save(2)
  assert.equal(ledgerWriteBusy(), true)
  await store.save(2)
  store.edit(2, { "1": "0.50" }, "expense")
  pending.resolve(await save(submitted)); await saving
  assert.equal(calls, 1)
  assert.deepEqual(submitted.allocations, [{ expense_transaction_id: 1, expected_review_version: 3, amount_cents: 100 }])
  assert.equal(submitted.expected_review_version, 1)
  assert.equal(store.entry(2).draft?.amounts["1"], "0.50")
  assert.equal(ledgerWriteBusy(), false)
})
test("unverified allocation receipt retains global lock; verified absence permits only explicit retry", async () => {
  const { api, planning } = fixture(), store = new AllocationsSessionStore(api, planning)
  await store.load(2); store.edit(2, { "1": "1.00" }, "expense")
  let submitted!: ReimbursementPayload, writes = 0
  api.saveReimbursement = async payload => { submitted = payload; writes++; return { status: "uncertain", message: "lost reply" } }
  await store.save(2); await store.save(2)
  assert.equal(writes, 1)
  planning.operation = async () => ({ status: "ok", value: { status: "saved", receipt: {
    operation_id: submitted.operation_id, kind: "reimbursement", payload_hash: "f".repeat(64), result: {},
  } } })
  await store.reconcile()
  assert.equal(ledgerWriteBusy(), true)
  planning.operation = async () => ({ status: "ok", value: { status: "absent", receipt: null } })
  await store.reconcile()
  assert.equal(store.getSnapshot().write, null)
  assert.equal(ledgerWriteBusy(), false)
  assert.equal(writes, 1)
})
test("unlink sends an explicit empty allocation set, not an invented negative expense", async () => {
  const { api, planning } = fixture(), store = new AllocationsSessionStore(api, planning)
  await store.load(2); store.edit(2, { "1": "1.00" }, "income")
  let submitted!: ReimbursementPayload
  const save = api.saveReimbursement
  api.saveReimbursement = payload => { submitted = payload; return save(payload) }
  await store.save(2, true)
  assert.deepEqual(submitted.allocations, [])
  assert.equal(submitted.remainder_kind, "income")
})
test("allocation pagination retains off-page draft versions and every saved linked-original baseline", async () => {
  const { api, planning } = fixture(), store = new AllocationsSessionStore(api, planning)
  const first = reimbursement()
  const linked = { ...first.candidates[0], id: 9, review_version: 8, allocated_cents: 25 }
  api.reimbursements = async (_, offset = 0) => ({ status: "ok", value: {
    ...first, candidate_offset: offset, candidate_limit: 20, candidate_total: 21,
    linked_originals: [linked],
    reimbursements: [{ incoming_transaction_id: 2, revision: 1, remainder_kind: "expense", review_version: null,
      allocations: [{ expense_transaction_id: 9, amount_cents: 25 }] }],
    candidates: offset ? [{ ...first.candidates[0], id: 3, review_version: 7 }] : first.candidates,
  } })
  await store.load(2)
  store.edit(2, { "9": "0.25", "1": "0.50" }, "expense")
  await store.load(2, 20)
  assert.equal(store.entry(2).draft?.amounts["1"], "0.50")
  assert.equal(store.entry(2).draft?.versions["1"], 3)
  assert.equal(store.entry(2).draft?.versions["9"], 8)
  assert.equal(store.entry(2).draft?.versions["3"], 7)
  let submitted!: ReimbursementPayload
  const save = api.saveReimbursement
  api.saveReimbursement = payload => { submitted = payload; return save(payload) }
  await store.save(2)
  assert.deepEqual(submitted.allocations, [
    { expense_transaction_id: 1, expected_review_version: 3, amount_cents: 50 },
    { expense_transaction_id: 9, expected_review_version: 8, amount_cents: 25 },
  ])
  assert.equal(ledgerWriteBusy(), false)
})
