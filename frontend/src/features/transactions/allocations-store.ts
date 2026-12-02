import { createPlanningRecordsClient } from "../../lib/api/planning-records-client.ts"
import { createPlanningClient } from "../../lib/api/planning-client.ts"
import { allocationMatches, parseAllocationSet, type ReimbursementPayload, type Reimbursements } from "../../lib/api/planning-records.ts"
import { payloadHash } from "../../lib/api/planning.ts"
import { parseCadCents } from "../../lib/money/cad.ts"
import { acquireLedgerWrite, releaseLedgerWrite } from "../../lib/state/ledger-write-lock.ts"
type Draft = { amounts: Record<string, string>; remainder: ReimbursementPayload["remainder_kind"];
  revision: number; reviewVersion: number; generation: number; versions: Record<string, number> }
type Write = { incoming: number; payload: ReimbursementPayload; generation: number; status: "pending" | "uncertain"; lock: string }
type Entry = { loaded: Reimbursements | null; loading: boolean; error: string; message: string; draft: Draft | null; conflict: boolean; rebaseReady: boolean }
const empty = (): Entry => ({ loaded: null, loading: false, error: "", message: "", draft: null, conflict: false, rebaseReady: false })
type State = { entries: Record<string, Entry>; write: Write | null; reconciling: boolean }
function fromSaved(value: Reimbursements): Draft {
  const saved = value.reimbursements[0]
  return { amounts: Object.fromEntries((saved?.allocations ?? []).map(row => [row.expense_transaction_id,
    `${BigInt(row.amount_cents) / 100n}.${(BigInt(row.amount_cents) % 100n).toString().padStart(2, "0")}`])),
    remainder: saved?.remainder_kind ?? (value.incoming_transaction?.kind === "income" ? "income" : value.incoming_transaction?.kind === "expense" ? "expense" : "unreviewed"),
    revision: saved?.revision ?? 0, reviewVersion: value.incoming_transaction!.review_version,
    generation: 0, versions: Object.fromEntries([...value.candidates, ...value.linked_originals].map(row => [row.id, row.review_version])) }
}
export class AllocationsSessionStore {
  private state: State = { entries: {}, write: null, reconciling: false }
  private listeners = new Set<() => void>()
  private generations = new Map<number, number>()
  private api: ReturnType<typeof createPlanningRecordsClient>
  private planning: ReturnType<typeof createPlanningClient>
  constructor(api = createPlanningRecordsClient(), planning = createPlanningClient()) { this.api = api; this.planning = planning }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  entry(id: number) { return this.state.entries[id] ?? empty() }
  private patch(id: number, value: Partial<Entry>, global: Partial<State> = {}) {
    this.state = { ...this.state, ...global, entries: { ...this.state.entries, [id]: { ...this.entry(id), ...value } } }
    this.listeners.forEach(listener => listener())
  }
  load = async (id: number, offset = this.entry(id).loaded?.candidate_offset ?? 0) => {
    if (this.state.write) return
    const generation = (this.generations.get(id) ?? 0) + 1
    this.generations.set(id, generation); this.patch(id, { loading: true, error: "", rebaseReady: false })
    const result = await this.api.reimbursements(id, offset, 20)
    if (this.generations.get(id) !== generation) return
    if (result.status === "ok") {
      const draft = this.entry(id).draft
      const originals = [...result.value.candidates, ...result.value.linked_originals]
      const versionChanged = draft && originals.some(row => (draft.amounts[row.id] ?? "").trim() &&
        draft.versions[row.id] !== undefined && draft.versions[row.id] !== row.review_version)
      const versions = { ...draft?.versions }
      for (const original of originals) if (!draft?.amounts[original.id]?.trim() || versions[original.id] === undefined) {
        versions[original.id] = original.review_version
      }
      this.patch(id, { loaded: result.value, loading: false, rebaseReady: true,
        draft: draft ? { ...draft, versions } : fromSaved(result.value),
        conflict: !!draft && (draft.revision !== (result.value.reimbursements[0]?.revision ?? 0) ||
          draft.reviewVersion !== result.value.incoming_transaction?.review_version || !!versionChanged) })
    } else this.patch(id, { loading: false, error: "Could not load saved allocations and eligible originals. Your draft is retained." })
  }
  edit = (id: number, amounts: Record<string, string>, remainder: Draft["remainder"]) => {
    const entry = this.entry(id)
    if (!entry.draft) return
    this.patch(id, { draft: { ...entry.draft, amounts, remainder, generation: entry.draft.generation + 1 }, message: "" })
  }
  rebase = (id: number, keep: boolean) => {
    const entry = this.entry(id)
    if (!entry.loaded || !entry.draft || this.state.write || entry.loading || entry.error || !entry.rebaseReady) return
    const saved = fromSaved(entry.loaded)
    this.patch(id, { conflict: false, draft: keep ? { ...saved, amounts: entry.draft.amounts, remainder: entry.draft.remainder,
      versions: { ...entry.draft.versions, ...saved.versions },
      generation: entry.draft.generation + 1 } : saved, message: "Allocation draft rebased. Inspect every original amount before saving." })
  }
  private acknowledge(write: Write, saved: ReturnType<typeof parseAllocationSet>) {
    const entry = this.entry(write.incoming), current = entry.draft
    const newer = current && current.generation !== write.generation
    releaseLedgerWrite(write.lock)
    this.patch(write.incoming, { draft: newer ? { ...current, revision: saved.revision, reviewVersion: saved.review_version! } : null,
      conflict: false, message: newer ? "Submitted allocations saved. Later allocation edits remain unsaved; reload and review original capacities." : "Allocations saved. Reports attribute linked offsets to their original expenses." },
    { write: null, reconciling: false })
    void this.load(write.incoming)
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("ledger-transactions-updated"))
      window.dispatchEvent(new Event("planning-updated"))
    }
  }
  save = async (id: number, unlink = false) => {
    const entry = this.entry(id), draft = entry.draft
    if (!draft || !entry.loaded || entry.loading || entry.error || entry.conflict || this.state.write) return
    const allocations: ReimbursementPayload["allocations"] = []
    for (const [target, input] of Object.entries(unlink ? {} : draft.amounts)) {
      if (!input.trim()) continue
      const cents = parseCadCents(input)
      if (cents === null || cents <= 0 || draft.versions[target] === undefined) {
        this.patch(id, { message: "Each linked original needs a positive exact CAD amount and a loaded review baseline. Blank means unlinked; reload missing originals before saving." }); return
      }
      allocations.push({ expense_transaction_id: Number(target), expected_review_version: draft.versions[target], amount_cents: cents })
    }
    const payload: ReimbursementPayload = { incoming_transaction_id: id, expected_review_version: draft.reviewVersion,
      expected_revision: draft.revision, operation_id: crypto.randomUUID().replaceAll("-", ""), remainder_kind: draft.remainder, allocations }
    const lock = `allocation:${payload.operation_id}`
    if (!acquireLedgerWrite(lock)) { this.patch(id, { message: "Another ledger decision is pending or unresolved. Recover it before saving allocations." }); return }
    const write: Write = { incoming: id, payload, generation: draft.generation, status: "pending", lock }
    this.generations.set(id, (this.generations.get(id) ?? 0) + 1)
    this.patch(id, { loading: false, message: "Saving allocation set…" }, { write })
    try {
      const result = await this.api.saveReimbursement(payload)
      if (result.status === "ok") this.acknowledge(write, result.value.result)
      else if (result.status === "conflict" || result.status === "rejected") {
        releaseLedgerWrite(lock)
        this.patch(id, { conflict: result.status === "conflict", rebaseReady: false, message: result.message }, { write: null })
      } else this.patch(id, { message: "Allocation save is unverified. Conflicting ledger decisions stay locked until exact-operation recovery." }, { write: { ...write, status: "uncertain" } })
    } catch { this.patch(id, { message: "Allocation save is unverified. Check its operation; do not replay it." }, { write: { ...write, status: "uncertain" } }) }
  }
  reconcile = async () => {
    const write = this.state.write
    if (!write || write.status !== "uncertain" || this.state.reconciling) return
    this.patch(write.incoming, {}, { reconciling: true })
    try {
      const result = await this.planning.operation(write.payload.operation_id)
      if (result.status === "ok" && result.value.status === "absent") {
        releaseLedgerWrite(write.lock)
        this.patch(write.incoming, { message: "Operation was not saved. Reload and inspect capacities before explicitly retrying." }, { write: null, reconciling: false })
        await this.load(write.incoming)
      } else if (result.status === "ok" && result.value.receipt?.operation_id === write.payload.operation_id &&
          result.value.receipt.kind === "reimbursement" && result.value.receipt.payload_hash === await payloadHash(write.payload)) {
        const saved = parseAllocationSet(result.value.receipt.result)
        if (!allocationMatches(saved, write.payload)) throw new Error("Wrong allocation receipt")
        this.acknowledge(write, saved)
      } else this.patch(write.incoming, { message: "The exact allocation save remains unverified; its lock is retained." }, { reconciling: false })
    } catch { this.patch(write.incoming, { message: "Could not verify the saved operation. Conflicting decisions remain locked." }, { reconciling: false }) }
  }
}
