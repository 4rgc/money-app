import assert from "node:assert/strict"
import { test } from "node:test"
import { obligationMatches, parseRecurring, parseObligation, type RecurringPayload } from "../src/lib/api/recurring.ts"
import { createRecurringClient } from "../src/lib/api/recurring-client.ts"
import { createPlanningClient } from "../src/lib/api/planning-client.ts"
import { payloadHash } from "../src/lib/api/planning.ts"
import { RecurringSessionStore } from "../src/features/recurring/session-store.ts"
import { BackupSessionStore } from "../src/features/backup/session-store.ts"
import { createBackupClient } from "../src/lib/api/backup-client.ts"
import { parseRestoreStatus, parseRestorePreview, type RestorePreview } from "../src/lib/api/backup.ts"

const obligation = () => ({ id: 1, revision: 1, name: "Fictional bill", section: "bill", cadence: "yearly",
  amount_cents: 100, anchor_date: "2024-02-29", category: "Other", status: "active", transaction_ids: [17],
  monthly_equivalent_cents: 9, annual_equivalent_cents: 100, monthly_equivalent_is_rounded: true, price_changes: [] })
test("recurring contracts preserve rounded equivalents, leap anchors, suggestions and unknown forecasts", () => {
  const record = parseObligation(obligation())
  assert.equal(record.monthly_equivalent_is_rounded, true)
  assert.equal(record.anchor_date, "2024-02-29")
  assert.throws(() => parseObligation({ ...obligation(), anchor_date: "2025-02-29" }))
  assert.throws(() => parseObligation({ ...obligation(), amount_cents: 1.001 }))
  const snapshot = parseRecurring({ month: "2027-02", bills: [obligation()], subscriptions: [], candidates: [],
    upcoming_estimates: [{ obligation_id: 1, name: "Fictional bill", date: "2027-02-28", amount_cents: 100,
      status: "estimate", transaction_ids: [], coverage: "unverified" }] })
  assert.equal(snapshot.upcoming_estimates[0].status, "estimate")
  assert.equal(snapshot.bills[0].status, "active")
})
test("recurring unknown writes serialize and exact receipts retain later edits across selection", async () => {
  let submitted!: RecurringPayload, writes = 0
  const snapshot = parseRecurring({ month: "2027-01", bills: [obligation()], subscriptions: [], candidates: [], upcoming_estimates: [] })
  const api: ReturnType<typeof createRecurringClient> = {
    recurring: async selected => ({ status: "ok", value: { ...snapshot, month: selected } }),
    saveRecurring: async payload => { submitted = payload; writes++; return { status: "uncertain", message: "lost reply" } },
  }
  const planning: ReturnType<typeof createPlanningClient> = {
    ...createPlanningClient(),
    operation: async () => ({ status: "ok", value: { status: "absent", receipt: null } }),
  }
  const store = new RecurringSessionStore(api, planning)
  await store.load()
  store.select(parseObligation(obligation()))
  store.edit({ amount: "2.00", priceEffectiveFrom: "2027-01-01" })
  await store.save()
  store.edit({ amount: "3.00" })
  store.create()
  await store.save()
  assert.equal(writes, 1)
  assert.equal(store.getSnapshot().write?.status, "uncertain")
  planning.operation = async () => ({ status: "ok", value: { status: "saved", receipt: {
    operation_id: submitted.operation_id, kind: "recurring", payload_hash: await payloadHash(submitted),
    result: { ...obligation(), revision: 2, amount_cents: 200, monthly_equivalent_cents: 17, annual_equivalent_cents: 200,
      price_history: [{ effective_from: "2027-01-01", amount_cents: 200, revision: 2 }] },
  } } })
  await store.reconcile()
  assert.equal(store.getSnapshot().write, null)
  assert.equal(store.getSnapshot().drafts["id:1"].amount, "3.00")
  assert.equal(store.getSnapshot().drafts["id:1"].revision, 2)
  assert.equal(store.getSnapshot().selected, "new")
  assert.equal(store.getSnapshot().drafts["id:1"].priceEffectiveFrom, "")
})
test("recurring edits require explicit amount-change effective dates and validate end dates before writing", async () => {
  const snapshot = parseRecurring({ month: "2027-01", bills: [obligation()], subscriptions: [], candidates: [], upcoming_estimates: [] })
  let writes = 0, payload!: RecurringPayload
  const api: ReturnType<typeof createRecurringClient> = {
    recurring: async selected => ({ status: "ok", value: { ...snapshot, month: selected } }),
    saveRecurring: async submitted => { writes++; payload = submitted; return { status: "uncertain", message: "fictional lost reply" } },
  }
  const store = new RecurringSessionStore(api, createPlanningClient())
  await store.load(); store.select(parseObligation(obligation()))
  store.edit({ amount: "2.00" }); await store.save()
  assert.equal(writes, 0)
  assert.match(store.getSnapshot().message, /effective date/)
  store.edit({ priceEffectiveFrom: "2027-01-01", endDate: "2023-12-31" }); await store.save()
  assert.equal(writes, 0)
  store.edit({ endDate: "2028-02-29", coverageStart: "2027-02" }); await store.save()
  assert.equal(writes, 1)
  assert.equal(payload.end_date, "2028-02-29")
  assert.equal(payload.coverage_start_month, "2027-02")
  assert.equal(payload.price_effective_from, "2027-01-01")
})
test("recurring receipts bind explicit end dates and effective-price revision history", () => {
  const payload: RecurringPayload = { id: 1, expected_revision: 1, operation_id: "a".repeat(32),
    name: "Fictional bill", section: "bill", cadence: "yearly", amount_cents: 100, anchor_date: "2024-02-29",
    category: "Other", status: "active", transaction_ids: [17], end_date: "2028-02-29",
    price_effective_from: "2027-02-28", coverage_start_month: "2027-02" }
  const record = parseObligation({ ...obligation(), revision: 2, end_date: payload.end_date,
    coverage_start_month: payload.coverage_start_month, price_history: [{ effective_from: "2027-02-28", amount_cents: 100, revision: 2 }] })
  assert.equal(obligationMatches(record, payload), true)
  assert.equal(obligationMatches({ ...record, end_date: null }, payload), false)
  assert.equal(obligationMatches({ ...record, price_history: [] }, payload), false)
})
test("recurring read binds server horizon, from-date and pagination without inventing future amounts", async () => {
  let path = ""
  let source: unknown = { month: "2027-01", horizon_months: 3, bills: [], subscriptions: [], candidates: [],
    upcoming_estimates: [{ obligation_id: 1, name: "Fictional bill", date: "2027-02-28", amount_cents: 100,
      expected_amount_cents: 100, status: "estimate", transaction_ids: [], coverage: "unverified" }],
    upcoming_scope: { from_date: "2027-01-25", to_date: "2027-03-31", horizon_months: 3, offset: 0, limit: 5, total: 1 },
    entity_pagination: { offset: 0, limit: 20, bills_total: 0, subscriptions_total: 0 },
    candidate_pagination: { offset: 0, limit: 20, total: 0 } }
  const api = createRecurringClient({ fetcher: async input => {
    path = String(input)
    const response = new Response(JSON.stringify(source), { headers: { "Content-Type": "application/json" } })
    Object.defineProperty(response, "url", { value: `http://127.0.0.1${path}` })
    return response
  } })
  const options = { horizon: 3, fromDate: "2027-01-25", upcomingOffset: 0, upcomingLimit: 5,
    entityOffset: 0, entityLimit: 20, candidateOffset: 0, candidateLimit: 20 }
  const result = await api.recurring("2027-01", options)
  assert.equal(result.status, "ok")
  assert.equal(new URL(path, "http://127.0.0.1").searchParams.get("horizon_months"), "3")
  assert.equal(new URL(path, "http://127.0.0.1").searchParams.get("from_date"), "2027-01-25")
  source = { ...(source as Record<string, unknown>), upcoming_scope: { from_date: "2027-01-01", to_date: "2027-03-31", horizon_months: 3, offset: 0, limit: 5, total: 1 } }
  assert.equal((await api.recurring("2027-01", options)).status, "failed")
})
const manifest = { format_version: 1, schema_version: 10, sha256: "c".repeat(64), size_bytes: 4096,
  created_at: "2026-11-25T00:00:00+00:00", table_counts: { transactions: 2 } }
const preview: RestorePreview = parseRestorePreview({ preview_token: "a".repeat(64), manifest,
  target_schema_version: 10, migration_required: false, max_package_bytes: 67108864,
  ownership_notice: "Only the owning service can activate this backup." })
test("restore contracts reject malformed identities and preserve absent versus refused", () => {
  assert.deepEqual(parseRestoreStatus({ status: "absent", receipt: null }), { status: "absent", receipt: null })
  assert.throws(() => parseRestoreStatus({ status: "saved", receipt: null }))
  assert.throws(() => parseRestorePreview({ ...preview, preview_token: "../private-path" }))
  assert.throws(() => parseRestorePreview({ ...preview, manifest: { ...manifest, format_version: 2 } }))
})
test("restore global operation lock survives refusal to retry and verifies exact saved replacement before reload", async () => {
  const originalReader = globalThis.FileReader
  class FakeReader {
    result = "data:application/octet-stream;base64,ZmFrZQ=="
    onload: (() => void) | null = null
    readAsDataURL() { this.onload?.() }
  }
  globalThis.FileReader = FakeReader as unknown as typeof FileReader
  try {
    let identifier = "", writes = 0, reloads = 0
    const api: ReturnType<typeof createBackupClient> = {
      ...createBackupClient(),
      previewRestore: async () => ({ status: "ok", value: preview }),
      restore: async (_, id) => { identifier = id; writes++; return { status: "uncertain", message: "lost reply" } },
      restoreStatus: async () => ({ status: "ok", value: { status: "uncertain", receipt: {
        operation_id: identifier, workspace_id: null, manifest, recovery_backup_available: true,
      } } }),
    }
    const store = new BackupSessionStore(api, () => { reloads++ })
    await store.chooseFile(new File(["fictional"], "fictional.money-backup"))
    assert.equal(store.getSnapshot().preview?.manifest.sha256, manifest.sha256)
    await store.restore()
    assert.equal(writes, 0)
    store.setConfirmed(true)
    await store.restore()
    assert.equal(store.getSnapshot().operation?.status, "uncertain")
    store.cancelPreview(); await store.restore()
    assert.equal(writes, 1)
    await store.reconcile()
    assert.equal(reloads, 0)
    assert.notEqual(store.getSnapshot().operation, null)
    api.restoreStatus = async () => ({ status: "ok", value: { status: "saved", receipt: {
      operation_id: identifier, workspace_id: "fictional-new-workspace", manifest: { ...manifest, sha256: "d".repeat(64) }, recovery_backup_available: true,
    } } })
    await store.reconcile()
    assert.equal(reloads, 0)
    api.restoreStatus = async () => ({ status: "ok", value: { status: "saved", receipt: {
      operation_id: identifier, workspace_id: "fictional-new-workspace", manifest, recovery_backup_available: true,
    } } })
    await store.reconcile()
    assert.equal(reloads, 1)
    assert.equal(writes, 1)
  } finally { globalThis.FileReader = originalReader }
})
