import assert from "node:assert/strict"
import { test } from "node:test"
import {
  createDraftController,
  writeResultFromApi,
} from "../src/lib/state/drafts.ts"
import {
  createScopedResource,
  createSelectionSet,
  sampleWorkspaceContext,
  workspaceKey,
} from "../src/lib/state/context.ts"

const hashA = "a".repeat(64)
const hashB = "b".repeat(64)

test("API outcomes retain conflict/rejection and uncertain distinctions", () => {
  assert.deepEqual(
    writeResultFromApi({ status: "conflict", message: "Reload." }),
    { status: "conflict", message: "Reload." }
  )
  assert.deepEqual(
    writeResultFromApi({ status: "rejected", message: "Invalid.", code: 400 }),
    { status: "rejected", message: "Invalid." }
  )
  assert.equal(
    writeResultFromApi({ status: "uncertain", message: "Unknown." }).status,
    "uncertain"
  )
  assert.equal(writeResultFromApi({ status: "aborted" }).status, "uncertain")
})

test("sample workspace identity requires explicit server fingerprint and changes with source", () => {
  assert.throws(() => workspaceKey({ source: "samples" }))
  assert.equal(
    workspaceKey({ source: "samples", sampleFingerprint: hashA }),
    `samples:${hashA}:`
  )
  assert.notEqual(
    workspaceKey({ source: "samples", sampleFingerprint: hashA }),
    workspaceKey({ source: "samples", sampleFingerprint: hashB })
  )
  assert.equal(
    workspaceKey(
      sampleWorkspaceContext({
        sources: { samples: { source_hash: hashA } },
      })
    ),
    `samples:${hashA}:`
  )
  assert.throws(() =>
    sampleWorkspaceContext({
      sources: { samples: { source_hash: null } },
    })
  )
})

test("resource ignores late prior-scope responses and never relabels stale data", async () => {
  const resource = createScopedResource<string>()
  let releaseOld!: (value: string) => void
  const oldLoad = resource.load(
    "ledger",
    () =>
      new Promise((resolve) => {
        releaseOld = resolve
      })
  )
  const newLoad = resource.load("samples:" + hashA, async () => "sample result")
  assert.equal(await newLoad, true)
  releaseOld("late ledger result")
  assert.equal(await oldLoad, false)
  assert.deepEqual(resource.snapshot(), {
    requestedKey: "samples:" + hashA,
    loadedKey: "samples:" + hashA,
    workspaceKey: "samples:" + hashA,
    value: "sample result",
    loading: false,
    error: null,
    requestId: 2,
  })
  await resource.load("samples:" + hashB, async () => {
    throw new Error("not exposed")
  })
  assert.equal(resource.snapshot().value, null)
  assert.match(
    resource.snapshot().error ?? "",
    /Previously loaded data remains scoped/
  )
})

test("failed filter refresh retains old data only under its original loaded key", async () => {
  const resource = createScopedResource<string>()
  await resource.load(
    "pending:0",
    async () => "pending page",
    "samples:" + hashA
  )
  assert.equal(
    await resource.load(
      "confirmed:0",
      async () => {
        throw new Error("fictional filter failure")
      },
      "samples:" + hashA
    ),
    false
  )
  assert.equal(resource.snapshot().requestedKey, "confirmed:0")
  assert.equal(resource.snapshot().loadedKey, "pending:0")
  assert.equal(resource.snapshot().value, "pending page")
  assert.notEqual(
    resource.snapshot().loadedKey,
    resource.snapshot().requestedKey
  )
})

test("selection is keyed by context, excludes ineligible rows and caps at 100", () => {
  const selection = createSelectionSet()
  const ledger = workspaceKey({ source: "ledger" })
  assert.equal(selection.select(ledger, "exception", 1, false), false)
  for (let index = 0; index < 100; index += 1) {
    assert.equal(selection.select(ledger, `g-${index}`, 1, true), true)
  }
  assert.equal(selection.select(ledger, "g-overflow", 1, true), false)
  const sample = workspaceKey({ source: "samples", sampleFingerprint: hashA })
  assert.deepEqual(selection.list(sample), [])
  selection.select(sample, "sample-group", 2, true)
  assert.deepEqual(
    selection.list(ledger).map((row) => row.id),
    []
  )
  assert.deepEqual(selection.list(sample), [
    { id: "sample-group", revision: 2 },
  ])
})

test("draft edits during save survive acknowledgment and require baseline reload", async () => {
  const drafts = createDraftController<{ category: string }>()
  const context = workspaceKey({ source: "ledger" })
  const baseline = { category: "Uncategorized" }
  drafts.edit(context, "transaction:1", 4, baseline, { category: "Dining" })
  let release!: (value: {
    status: "saved"
    value: { category: string }
  }) => void
  const write = () =>
    new Promise<{ status: "saved"; value: { category: string } }>((resolve) => {
      release = resolve
    })
  const first = drafts.save(context, "transaction:1", 4, write)
  const duplicate = drafts.save(context, "transaction:1", 4, write)
  assert.equal(first, duplicate)
  assert.equal(
    drafts.edit(context, "transaction:1", 4, baseline, {
      category: "Groceries",
    }),
    true
  )
  await Promise.resolve()
  release({ status: "saved", value: { category: "Dining" } })
  await first
  assert.deepEqual(drafts.get(context, "transaction:1", 4), {
    contextKey: context,
    identity: "transaction:1",
    revision: 4,
    baseline: { category: "Dining" },
    value: { category: "Groceries" },
    generation: 2,
    status: "saved-needs-reload",
    message:
      "The earlier edit saved. Reload the baseline before saving newer edits.",
  })
  assert.equal(
    drafts.edit(context, "transaction:1", 4, baseline, { category: "Other" }),
    false
  )
})

test("conflict preserves edits, and uncertain writes require explicit reconciliation", async () => {
  const drafts = createDraftController<string>()
  const context = workspaceKey({ source: "samples", sampleFingerprint: hashA })
  drafts.edit(context, "group:fictional", 2, "old", "proposed")
  await drafts.save(context, "group:fictional", 2, async () => ({
    status: "conflict",
    message: "Reload before applying.",
  }))
  assert.equal(drafts.get(context, "group:fictional", 2)?.status, "conflict")

  assert.equal(
    drafts.edit(context, "group:fictional", 2, "old", "new proposal"),
    false
  )
  assert.equal(
    drafts.reloadBaseline(context, "group:fictional", 2, 3, "server value"),
    true
  )
  drafts.edit(context, "group:fictional", 3, "server value", "new proposal")
  await drafts.save(context, "group:fictional", 3, async () => ({
    status: "uncertain",
    message: "Outcome unknown.",
  }))
  assert.equal(drafts.get(context, "group:fictional", 3)?.status, "uncertain")
  assert.equal(
    drafts.edit(context, "group:fictional", 2, "old", "replayed"),
    false
  )
  assert.deepEqual(
    await drafts.reconcile(context, "group:fictional", 3, async () => ({
      status: "ambiguous",
    })),
    { status: "ambiguous" }
  )
  assert.equal(drafts.get(context, "group:fictional", 3)?.status, "uncertain")
  assert.equal(drafts.discard(context, "group:fictional", 2), false)
  drafts.clearContext(context)
  assert.equal(drafts.get(context, "group:fictional", 3)?.status, "uncertain")
  assert.deepEqual(
    await drafts.reconcile(context, "group:fictional", 3, async () => ({
      status: "not-applied",
    })),
    { status: "not-applied" }
  )
  assert.equal(drafts.get(context, "group:fictional", 3)?.status, "editing")
})

test("confirmed uncertain write preserves newer edits and locks across revisions", async () => {
  const drafts = createDraftController<string>()
  const context = workspaceKey({ source: "ledger" })
  drafts.edit(context, "transaction:fictional", 5, "before", "submitted")
  let finish!: (value: { status: "uncertain"; message: string }) => void
  const saving = drafts.save(
    context,
    "transaction:fictional",
    5,
    async () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  assert.equal(
    drafts.edit(context, "transaction:fictional", 6, "refreshed", "newer edit"),
    false
  )
  await Promise.resolve()
  drafts.edit(context, "transaction:fictional", 5, "before", "newer edit")
  finish({ status: "uncertain", message: "Outcome unknown." })
  await saving
  assert.equal(
    drafts.edit(context, "transaction:fictional", 6, "refreshed", "resubmit"),
    false
  )
  const confirmed = await drafts.reconcile(
    context,
    "transaction:fictional",
    5,
    async () => ({ status: "confirmed", value: "submitted" })
  )
  assert.deepEqual(confirmed, { status: "confirmed", value: "submitted" })
  assert.deepEqual(drafts.get(context, "transaction:fictional", 5), {
    contextKey: context,
    identity: "transaction:fictional",
    revision: 5,
    baseline: "submitted",
    value: "newer edit",
    generation: 2,
    status: "saved-needs-reload",
    message:
      "The earlier edit saved. Reload the baseline before saving newer edits.",
  })
  assert.equal(
    drafts.reloadBaseline(context, "transaction:fictional", 5, 6, "submitted"),
    true
  )
  assert.equal(
    drafts.get(context, "transaction:fictional", 6)?.value,
    "newer edit"
  )
})

test("draft revision guard holds across edits and pending writes", async () => {
  const drafts = createDraftController<string>()
  const context = workspaceKey({ source: "ledger" })
  let calls = 0
  let finish!: (result: { status: "saved"; value: string }) => void
  const write = () => {
    calls += 1
    return new Promise<{ status: "saved"; value: string }>((resolve) => {
      finish = resolve
    })
  }

  assert.equal(
    drafts.edit(context, "transaction:revision-guard", 5, "base", "first"),
    true
  )
  const wrongRevision = await drafts.save(
    context,
    "transaction:revision-guard",
    6,
    write
  )
  assert.equal(wrongRevision.status, "rejected")
  assert.equal(calls, 0)

  const pending = drafts.save(context, "transaction:revision-guard", 5, write)
  assert.equal(
    drafts.edit(context, "transaction:revision-guard", 5, "base", "newer"),
    true
  )
  assert.equal(
    drafts.edit(
      context,
      "transaction:revision-guard",
      6,
      "refreshed",
      "wrong-scope"
    ),
    false
  )
  const mismatchedSave = await drafts.save(
    context,
    "transaction:revision-guard",
    6,
    write
  )
  assert.equal(mismatchedSave.status, "rejected")
  assert.equal(calls, 1)
  assert.equal(
    drafts.get(context, "transaction:revision-guard", 5)?.value,
    "newer"
  )
  await Promise.resolve()
  finish({ status: "saved", value: "first" })
  await pending
})
