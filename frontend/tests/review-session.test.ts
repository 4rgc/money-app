import assert from "node:assert/strict"
import { test } from "node:test"
import type { CategorizationGroup } from "../src/lib/api/categorization.ts"
import { recoverApproval } from "../src/features/review/recovery.ts"
import type { ApprovalOperation } from "../src/features/review/session.tsx"
import { preserveNewerChoices, removeSubmittedGeneration } from "../src/features/review/session-state.ts"

const operation: ApprovalOperation = {
  source: "ledger",
  selected: [
    { id: "a", revision: 2, description: "Fictional cafe A", category: "Health", kind: "expense" },
    { id: "b", revision: 3, description: "Fictional cafe B", category: "Dining", kind: "expense" },
  ],
  editGenerations: { a: 4, b: 1 },
  selectionGenerations: { a: 5, b: 2 },
}

function group(id: string, status: string): CategorizationGroup {
  return { id, status, revision: 1, description: id, location: "", country: null,
    occurrences: 1, kind: null, proposed_kind: null, proposed_category: null,
    category_scores: null, reason: null, provenance: {}, merchant_match: null, variants: [] }
}

test("uncertain approval resolves only after every submitted group is found approved across pages", async () => {
  const calls: number[] = []
  const result = await recoverApproval(operation, async (_source, offset) => {
    calls.push(offset)
    return { status: "ok", value: offset === 0
      ? { groups: [group("a", "approved")], total: 2 }
      : { groups: [group("b", "approved")], total: 2 } }
  })
  assert.equal(result.status, "reviewed")
  assert.deepEqual(calls, [0, 1])
})

test("missing or still-pending submitted group remains unresolved", async () => {
  for (const rows of [[group("a", "approved")], [group("a", "approved"), group("b", "proposed")]]) {
    const result = await recoverApproval(operation, async () => ({
      status: "ok", value: { groups: rows, total: rows.length },
    }))
    assert.equal(result.status, "unresolved")
  }
})

test("failed saved-state read never resolves an uncertain approval", async () => {
  const result = await recoverApproval(operation, async () => ({
    status: "failed", message: "fictional failure",
  }))
  assert.equal(result.status, "unresolved")
})

test("resolved submission removes only the captured draft and selection generations", () => {
  const ids = new Set(["a", "b"])
  assert.deepEqual(removeSubmittedGeneration(
    { a: { generation: 4, value: "submitted" }, b: { generation: 2, value: "newer" } },
    ids,
    { a: 4, b: 1 },
  ), { b: { generation: 2, value: "newer" } })
})

test("later choices stay discoverable after acknowledged and reconciled submissions", () => {
  for (const outcome of ["saved", "reviewed"] as const) {
    const next = preserveNewerChoices({}, { a: { generation: 5 }, b: { generation: 1 } },
      new Set(["a", "b"]), operation, outcome)
    assert.deepEqual(Object.keys(next), ["a"])
    assert.equal(next.a.submitted.category, "Health")
    assert.equal(next.a.outcome, outcome)
  }
  assert.deepEqual(preserveNewerChoices({}, { a: { generation: 5 } },
    new Set(["unrelated"]), operation, "saved"), {})
})
