import { createRecurringClient } from "../../lib/api/recurring-client.ts"
import { createPlanningClient } from "../../lib/api/planning-client.ts"
import { isoDate, obligationMatches, parseObligation, type Obligation, type RecurringCandidate, type RecurringPayload, type RecurringSnapshot } from "../../lib/api/recurring.ts"
import { payloadHash } from "../../lib/api/planning.ts"
import { parseCadCents } from "../../lib/money/cad.ts"
import { calendarMonth } from "../../lib/planning/calendar.ts"

export type ObligationDraft = { id: number | null; revision: number; generation: number; name: string
  amount: string; cadence: "monthly" | "yearly"; section: "bill" | "subscription"; anchor: string
  category: RecurringPayload["category"]; status: "active" | "paused"; transactionIds: number[]
  endDate: string; priceEffectiveFrom: string; coverageStart: string; baselineAmount: number | null }
type Write = { key: string; generation: number; payload: RecurringPayload; status: "pending" | "uncertain" }
type State = { month: string; loaded: RecurringSnapshot | null; loading: boolean; error: string
  selected: string | null; drafts: Record<string, ObligationDraft>; write: Write | null; message: string
  reconciling: boolean; conflict: boolean; cancellation: boolean; entityOffset: number; candidateOffset: number
  upcomingOffset: number; records: Record<number, Obligation>; rebaseReady: boolean }
function amountInput(cents: number) { return `${BigInt(cents) / 100n}.${(BigInt(cents) % 100n).toString().padStart(2, "0")}` }
function draftFrom(record: Obligation | RecurringCandidate): ObligationDraft {
  return { id: "id" in record ? record.id : null, revision: "revision" in record ? record.revision : 0, generation: 0,
    name: record.name, amount: amountInput(record.amount_cents), cadence: record.cadence,
    section: "section" in record ? record.section : "bill", anchor: record.anchor_date,
    category: record.category, status: "status" in record ? record.status : "active",
    endDate: "end_date" in record ? record.end_date ?? "" : "", priceEffectiveFrom: "",
    coverageStart: "coverage_start_month" in record ? record.coverage_start_month ?? "" : "",
    baselineAmount: "id" in record ? record.amount_cents : null,
    transactionIds: [...("explicit_transaction_ids" in record ? record.explicit_transaction_ids : record.transaction_ids)] }
}
export class RecurringSessionStore {
  private state: State = { month: calendarMonth(), loaded: null, loading: false, error: "", selected: null,
    drafts: {}, write: null, message: "", reconciling: false, conflict: false, cancellation: false,
    entityOffset: 0, candidateOffset: 0, upcomingOffset: 0, records: {}, rebaseReady: false }
  private listeners = new Set<() => void>()
  private generation = 0
  private api: ReturnType<typeof createRecurringClient>
  private planning: ReturnType<typeof createPlanningClient>
  constructor(api = createRecurringClient(), planning = createPlanningClient()) { this.api = api; this.planning = planning }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private patch(update: Partial<State>) { this.state = { ...this.state, ...update }; this.listeners.forEach(listener => listener()) }
  setMonth = (selected: string) => { this.patch({ month: selected, upcomingOffset: 0 }); void this.load() }
  page = (collection: "entities" | "candidates" | "upcoming", offset: number) => {
    if (this.state.loading) return
    this.patch(collection === "entities" ? { entityOffset: offset } : collection === "candidates" ? { candidateOffset: offset } : { upcomingOffset: offset })
    void this.load()
  }
  load = async () => {
    const generation = ++this.generation, selected = this.state.month
    this.patch({ loading: true, error: "", rebaseReady: false })
    const result = await this.api.recurring(selected, { horizon: 3, entityOffset: this.state.entityOffset, entityLimit: 20,
      candidateOffset: this.state.candidateOffset, candidateLimit: 20, upcomingOffset: this.state.upcomingOffset, upcomingLimit: 20 })
    if (generation !== this.generation) return
    if (result.status === "ok") this.patch({ loaded: result.value, loading: false, rebaseReady: true,
      records: { ...this.state.records, ...Object.fromEntries([...result.value.bills, ...result.value.subscriptions].map(row => [row.id, row])) } })
    else this.patch({ loading: false, error: "Could not load recurring payments. Any retained list is stale; retry before saving." })
  }
  select = (record: Obligation | RecurringCandidate) => {
    const key = "id" in record ? `id:${record.id}` : `candidate:${record.key}`
    this.patch({ selected: key, drafts: { ...this.state.drafts, [key]: this.state.drafts[key] ?? draftFrom(record) },
      conflict: false, cancellation: false, message: "" })
  }
  create = () => {
    this.patch({ selected: "new", drafts: { ...this.state.drafts, new: this.state.drafts.new ?? {
      id: null, revision: 0, generation: 0, name: "", amount: "", cadence: "monthly", section: "bill", anchor: "",
      category: "Other", status: "active", transactionIds: [], endDate: "", priceEffectiveFrom: "", coverageStart: "", baselineAmount: null,
    } }, cancellation: false, conflict: false, message: "" })
  }
  edit = (changes: Partial<ObligationDraft>) => {
    const key = this.state.selected
    if (!key || !this.state.drafts[key]) return
    const draft = this.state.drafts[key]
    this.patch({ drafts: { ...this.state.drafts, [key]: { ...draft, ...changes, generation: draft.generation + 1 } }, cancellation: false })
  }
  requestCancellation = () => this.patch({ cancellation: true })
  cancelCancellation = () => this.patch({ cancellation: false })
  rebase = () => {
    const key = this.state.selected, draft = key && this.state.drafts[key]
    if (!key || !draft || this.state.loading || this.state.write || !this.state.loaded || this.state.error || !this.state.rebaseReady) return
    const saved = [...this.state.loaded.bills, ...this.state.loaded.subscriptions].find(row => row.id === draft.id)
    if (!saved) return
    this.patch({ drafts: { ...this.state.drafts, [key]: { ...draft, revision: saved.revision, baselineAmount: saved.amount_cents, generation: draft.generation + 1 } },
      conflict: false, message: "Draft retained on the loaded revision. Compare with the saved values before saving." })
  }
  private acknowledge(write: Write, obligation: Obligation) {
    const drafts = { ...this.state.drafts }, current = drafts[write.key]
    const key = `id:${obligation.id}`
    const newer = current && current.generation !== write.generation
    delete drafts[write.key]
    drafts[key] = newer ? { ...current, id: obligation.id, revision: obligation.revision,
      status: write.payload.status === "paused" ? "paused" : current.status, baselineAmount: obligation.amount_cents,
      priceEffectiveFrom: current.priceEffectiveFrom === (write.payload.price_effective_from ?? "") ? "" : current.priceEffectiveFrom } : draftFrom(obligation)
    this.patch({ drafts, records: { ...this.state.records, [obligation.id]: obligation },
      selected: this.state.selected === write.key ? key : this.state.selected,
      write: null, reconciling: false, cancellation: false, conflict: false,
      message: newer ? "Submitted obligation saved. Your later edits remain unsaved." : "Obligation saved. Forecasts remain estimates, not booked expenses." })
    void this.load()
    if (typeof window !== "undefined") window.dispatchEvent(new Event("planning-updated"))
  }
  save = async (cancel = false) => {
    const key = this.state.selected, draft = key && this.state.drafts[key]
    if (!key || !draft || this.state.write || this.state.loading || this.state.error || this.state.conflict) return
    const amount = parseCadCents(draft.amount)
    if (!draft.name.trim() || draft.name.trim().length > 100 || amount === null || amount <= 0 ||
        !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(draft.anchor)) {
      this.patch({ message: "Enter a name, a positive exact CAD amount and a valid calendar anchor." }); return
    }
    try {
      isoDate(draft.anchor)
      if (draft.endDate) isoDate(draft.endDate)
      if (draft.priceEffectiveFrom) isoDate(draft.priceEffectiveFrom)
    } catch { this.patch({ message: "Use valid calendar dates for the anchor, end date and price effective date." }); return }
    if ((draft.endDate && draft.endDate < draft.anchor) || (draft.priceEffectiveFrom && draft.priceEffectiveFrom < draft.anchor)) {
      this.patch({ message: "End date and price effective date cannot precede the calendar anchor." }); return
    }
    if (draft.id !== null && amount !== draft.baselineAmount && !draft.priceEffectiveFrom) {
      this.patch({ message: "Choose an explicit price effective date before changing the saved expected amount. Earlier prices remain in history." }); return
    }
    if (cancel && !this.state.cancellation) return
    const payload: RecurringPayload = { id: draft.id, expected_revision: draft.revision, operation_id: crypto.randomUUID().replaceAll("-", ""),
      name: draft.name.trim(), section: draft.section, cadence: draft.cadence, amount_cents: amount,
      anchor_date: draft.anchor, category: draft.category, status: cancel ? "paused" : draft.status, transaction_ids: [...draft.transactionIds],
      end_date: draft.endDate || null, coverage_start_month: draft.cadence === "yearly" ? draft.coverageStart || null : null,
      ...(draft.priceEffectiveFrom ? { price_effective_from: draft.priceEffectiveFrom } : {}) }
    const write: Write = { key, generation: draft.generation, payload, status: "pending" }
    this.patch({ write, message: "Saving obligation…" })
    try {
      const result = await this.api.saveRecurring(payload)
      if (result.status === "ok") this.acknowledge(write, result.value.obligation)
      else if (result.status === "conflict" || result.status === "rejected") this.patch({
        write: null, conflict: result.status === "conflict", rebaseReady: false, message: result.message })
      else this.patch({ write: { ...write, status: "uncertain" }, message: "The save outcome is unknown. Check its operation before another obligation write." })
    } catch { this.patch({ write: { ...write, status: "uncertain" }, message: "This save could not be verified. Do not replay it." }) }
  }
  reconcile = async () => {
    const write = this.state.write
    if (!write || write.status !== "uncertain" || this.state.reconciling) return
    this.patch({ reconciling: true })
    try {
      const result = await this.planning.operation(write.payload.operation_id)
      if (result.status === "ok" && result.value.status === "absent") {
        this.patch({ write: null, reconciling: false, message: "The operation was not saved. Reloaded state must be reviewed before an explicit retry." })
        await this.load()
      } else if (result.status === "ok" && result.value.receipt?.operation_id === write.payload.operation_id &&
          result.value.receipt.kind === "recurring" && result.value.receipt.payload_hash === await payloadHash(write.payload)) {
        const obligation = parseObligation(result.value.receipt.result)
        if (!obligationMatches(obligation, write.payload)) throw new Error("Wrong receipt result")
        this.acknowledge(write, obligation)
      } else this.patch({ reconciling: false, message: "The exact operation remains unverified. Its write lock is retained." })
    } catch { this.patch({ reconciling: false, message: "Could not verify saved state. Retry checking; do not replay the save." }) }
  }
}
