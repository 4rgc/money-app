import { createPlanningRecordsClient } from "../../lib/api/planning-records-client.ts"
import { createPlanningClient } from "../../lib/api/planning-client.ts"
import { groupMatches, parseGroup, type GroupPayload, type IrregularPlan } from "../../lib/api/planning-records.ts"
import { payloadHash } from "../../lib/api/planning.ts"
import { parseCadCents } from "../../lib/money/cad.ts"
type Draft = { id: number | null; revision: number; name: string; year: string; amount: string; complete: boolean; generation: number }
type Write = { key: string; generation: number; payload: GroupPayload; status: "pending" | "uncertain" }
type State = { records: IrregularPlan[]; loaded: boolean; loading: boolean; error: string; drafts: Record<string, Draft>
  selected: string | null; write: Write | null; reconciling: boolean; conflict: boolean; message: string; rebaseReady: boolean }
function draftFrom(row: IrregularPlan): Draft {
  return { id: row.id, revision: row.revision, name: row.name, year: String(row.start_year),
    amount: `${BigInt(row.planned_cents) / 100n}.${(BigInt(row.planned_cents) % 100n).toString().padStart(2, "0")}`,
    complete: row.complete, generation: 0 }
}
export class GroupsSessionStore {
  private state: State = { records: [], loaded: false, loading: false, error: "", drafts: {}, selected: null,
    write: null, reconciling: false, conflict: false, message: "", rebaseReady: false }
  private listeners = new Set<() => void>()
  private generation = 0
  private api: ReturnType<typeof createPlanningRecordsClient>
  private planning: ReturnType<typeof createPlanningClient>
  constructor(api = createPlanningRecordsClient(), planning = createPlanningClient()) { this.api = api; this.planning = planning }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private patch(value: Partial<State>) { this.state = { ...this.state, ...value }; this.listeners.forEach(listener => listener()) }
  load = async () => {
    const generation = ++this.generation
    this.patch({ loading: true, error: "", rebaseReady: false })
    const result = await this.api.groups()
    if (generation !== this.generation) return
    if (result.status === "ok") this.patch({ records: result.value, loaded: true, loading: false, rebaseReady: true })
    else this.patch({ loading: false, error: "Could not load irregular group plans. Retained values are stale; retry." })
  }
  select = (row: IrregularPlan) => this.patch({ selected: String(row.id),
    drafts: { ...this.state.drafts, [row.id]: this.state.drafts[String(row.id)] ?? draftFrom(row) }, conflict: false })
  create = () => this.patch({ selected: "new", conflict: false, drafts: { ...this.state.drafts, new: this.state.drafts.new ?? {
    id: null, revision: 0, name: "", year: String(new Date().getFullYear()), amount: "", complete: false, generation: 0,
  } } })
  edit = (changes: Partial<Draft>) => {
    const key = this.state.selected
    if (!key || !this.state.drafts[key]) return
    const draft = this.state.drafts[key]
    this.patch({ drafts: { ...this.state.drafts, [key]: { ...draft, ...changes, generation: draft.generation + 1 } } })
  }
  rebase = (keep: boolean) => {
    const key = this.state.selected, draft = key && this.state.drafts[key]
    if (!key || !draft || this.state.loading || this.state.error || this.state.write || !this.state.rebaseReady) return
    const saved = this.state.records.find(row => row.id === draft.id)
    if (!saved) return
    this.patch({ conflict: false, drafts: { ...this.state.drafts, [key]: keep ?
      { ...draft, revision: saved.revision, generation: draft.generation + 1 } : draftFrom(saved) } })
  }
  private acknowledge(write: Write, saved: IrregularPlan) {
    const drafts = { ...this.state.drafts }, current = drafts[write.key], key = String(saved.id)
    delete drafts[write.key]
    drafts[key] = current && current.generation !== write.generation ? { ...current, id: saved.id, revision: saved.revision } : draftFrom(saved)
    this.patch({ write: null, reconciling: false, conflict: false, drafts,
      selected: this.state.selected === write.key ? key : this.state.selected,
      message: "Group plan saved. Any later draft edits remain unsaved." })
    void this.load()
    if (typeof window !== "undefined") window.dispatchEvent(new Event("planning-updated"))
  }
  save = async () => {
    const key = this.state.selected, draft = key && this.state.drafts[key]
    if (!key || !draft || this.state.write || this.state.loading || this.state.error || this.state.conflict) return
    const cents = parseCadCents(draft.amount), year = Number(draft.year)
    if (!draft.name.trim() || draft.name.trim().length > 100 || cents === null || cents < 0 ||
        !/^[0-9]{1,4}$/.test(draft.year) || !Number.isInteger(year) || year < 1 || year > 9998) {
      this.patch({ message: "Enter an exact group label, a start year from 1 to 9998 and a nonnegative CAD plan with at most two decimal places." }); return
    }
    const payload: GroupPayload = { id: draft.id, expected_revision: draft.revision, operation_id: crypto.randomUUID().replaceAll("-", ""),
      name: draft.name.trim(), start_year: year, planned_cents: cents, complete: draft.complete }
    const write: Write = { key, generation: draft.generation, payload, status: "pending" }
    this.patch({ write, message: "Saving group plan…" })
    try {
      const result = await this.api.saveGroup(payload)
      if (result.status === "ok") this.acknowledge(write, result.value.result)
      else if (result.status === "conflict" || result.status === "rejected") this.patch({
        write: null, conflict: result.status === "conflict", rebaseReady: false, message: result.message })
      else this.patch({ write: { ...write, status: "uncertain" }, message: "Group save is unverified. Check the exact operation before another save." })
    } catch { this.patch({ write: { ...write, status: "uncertain" }, message: "Group save is unverified. Do not replay it." }) }
  }
  reconcile = async () => {
    const write = this.state.write
    if (!write || write.status !== "uncertain" || this.state.reconciling) return
    this.patch({ reconciling: true })
    try {
      const result = await this.planning.operation(write.payload.operation_id)
      if (result.status === "ok" && result.value.status === "absent") {
        this.patch({ write: null, reconciling: false, message: "Operation was not saved. Reload and review before explicitly retrying." })
        await this.load()
      } else if (result.status === "ok" && result.value.receipt?.operation_id === write.payload.operation_id &&
          result.value.receipt.kind === "group" && result.value.receipt.payload_hash === await payloadHash(write.payload)) {
        const saved = parseGroup(result.value.receipt.result)
        if (!groupMatches(saved, write.payload)) throw new Error("Wrong saved group")
        this.acknowledge(write, saved)
      } else this.patch({ reconciling: false, message: "The exact group save remains unverified. Its lock is retained." })
    } catch { this.patch({ reconciling: false, message: "Could not verify the saved group operation. Its lock is retained." }) }
  }
}
