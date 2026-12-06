import { createPlanningClient } from "../../lib/api/planning-client.ts"
import { parseBudget, payloadHash, receiptMatches, type Budget, type BudgetPayload } from "../../lib/api/planning.ts"
import { budgetPayload, draftFromBudget, type BudgetDraft } from "./model.ts"
import { adjacentMonth, calendarMonth } from "../../lib/planning/calendar.ts"

type Write = { status: "pending" | "uncertain"; payload: BudgetPayload; generation: number }
type Entry = { saved: Budget | null; draft: BudgetDraft | null; loading: boolean; error: string
  message: string; write: Write | null; reconciling: boolean; conflict: boolean
  copyLoading: boolean; copyPreview: Budget | null; rebaseReady: boolean }
const emptyEntry = (): Entry => ({ saved: null, draft: null, loading: false, error: "", message: "",
  write: null, reconciling: false, conflict: false, copyLoading: false, copyPreview: null, rebaseReady: false })
type State = { month: string; entries: Record<string, Entry> }
export class BudgetsSessionStore {
  private state: State = { month: adjacentMonth(calendarMonth(), 1), entries: {} }
  private listeners = new Set<() => void>()
  private reads = new Map<string, number>()
  private copies = new Map<string, number>()
  private api: ReturnType<typeof createPlanningClient>
  constructor(api = createPlanningClient()) { this.api = api }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  entry(selected = this.state.month) { return this.state.entries[selected] ?? emptyEntry() }
  private patch(selected: string, changes: Partial<Entry>) {
    this.state = { ...this.state, entries: { ...this.state.entries, [selected]: { ...this.entry(selected), ...changes } } }
    this.listeners.forEach(listener => listener())
  }
  setMonth = (selected: string) => {
    this.state = { ...this.state, month: selected }
    this.listeners.forEach(listener => listener())
  }
  load = async (selected = this.state.month) => {
    if (this.entry(selected).write) return
    const generation = (this.reads.get(selected) ?? 0) + 1
    this.reads.set(selected, generation)
    this.patch(selected, { loading: true, error: "", rebaseReady: false })
    const result = await this.api.budget(selected)
    if (this.reads.get(selected) !== generation) return
    if (result.status === "ok") {
      const entry = this.entry(selected)
      this.patch(selected, { saved: result.value, loading: false, rebaseReady: true,
        draft: entry.draft ?? draftFromBudget(result.value),
        conflict: !!entry.draft && entry.draft.expectedRevision !== result.value.revision })
    } else this.patch(selected, { loading: false, error: "Could not load the saved budget. Retry; your draft is retained." })
  }
  edit = (changes: Partial<Pick<BudgetDraft, "income" | "targets">>) => {
    const selected = this.state.month, entry = this.entry(selected)
    if (!entry.draft) return
    this.copies.set(selected, (this.copies.get(selected) ?? 0) + 1)
    this.patch(selected, { draft: { ...entry.draft, ...changes, generation: entry.draft.generation + 1 },
      copyPreview: null, copyLoading: false, message: "" })
  }
  rebase = () => {
    const selected = this.state.month, entry = this.entry(selected)
    if (!entry.saved || !entry.draft || entry.write || entry.loading || !entry.rebaseReady) return
    this.patch(selected, { conflict: false, draft: { ...entry.draft, expectedRevision: entry.saved.revision,
      generation: entry.draft.generation + 1 }, message: "Your draft now uses this saved revision. Review it before saving." })
  }
  discard = () => {
    const selected = this.state.month, entry = this.entry(selected)
    if (!entry.saved || entry.write || entry.loading || (entry.conflict && !entry.rebaseReady)) return
    this.patch(selected, { draft: draftFromBudget(entry.saved), conflict: false, copyPreview: null, message: "Saved budget loaded into the form." })
  }
  previewCopy = async () => {
    const selected = this.state.month, entry = this.entry(selected)
    if (!entry.draft || entry.write || entry.loading || entry.copyLoading) return
    const generation = (this.copies.get(selected) ?? 0) + 1
    this.copies.set(selected, generation)
    const draftGeneration = entry.draft.generation
    this.patch(selected, { copyLoading: true, copyPreview: null })
    const result = await this.api.budget(adjacentMonth(selected, -1))
    if (this.copies.get(selected) !== generation || this.entry(selected).draft?.generation !== draftGeneration) return
    this.patch(selected, { copyLoading: false, copyPreview: result.status === "ok" ? result.value : null,
      message: result.status === "ok" ? "Previous month loaded for inspection. Nothing has been saved." : "Could not load the previous month. Your draft is unchanged." })
  }
  useCopy = () => {
    const selected = this.state.month, entry = this.entry(selected)
    if (!entry.copyPreview || !entry.draft || entry.write) return
    const source = entry.copyPreview
    this.patch(selected, { draft: { ...draftFromBudget(source), expectedRevision: entry.draft.expectedRevision,
      generation: entry.draft.generation + 1, copyFrom: { month: source.month, revision: source.revision } },
      copyPreview: null, message: `Copied ${source.month} into this draft. Save explicitly to keep it.` })
  }
  private acknowledge(selected: string, write: Write, budget: Budget) {
    const entry = this.entry(selected)
    const newer = entry.draft && entry.draft.generation !== write.generation
    this.patch(selected, { saved: budget, write: null, reconciling: false, conflict: false,
      draft: newer ? { ...entry.draft!, expectedRevision: budget.revision } : draftFromBudget(budget),
      message: newer ? "Submitted budget saved. Your later edits remain unsaved." : "Budget saved. This is a plan, not booked spending." })
    if (typeof window !== "undefined") window.dispatchEvent(new Event("planning-updated"))
  }
  save = async () => {
    const selected = this.state.month, entry = this.entry(selected)
    if (!entry.draft || !entry.saved || entry.write || entry.loading || entry.error || entry.conflict) return
    const identifier = globalThis.crypto.randomUUID().replaceAll("-", "")
    const payload = budgetPayload(selected, entry.draft, identifier)
    if (!payload) { this.patch(selected, { message: "Use nonnegative CAD amounts with at most two decimal places. Leave a field blank to unset it." }); return }
    const write: Write = { status: "pending", payload, generation: entry.draft.generation }
    this.reads.set(selected, (this.reads.get(selected) ?? 0) + 1)
    this.patch(selected, { write, copyPreview: null, message: "Saving budget…" })
    try {
      const result = await this.api.saveBudget(payload)
      if (result.status === "ok") this.acknowledge(selected, write, result.value.budget)
      else if (result.status === "conflict" || result.status === "rejected") this.patch(selected, {
        write: null, conflict: result.status === "conflict", rebaseReady: false,
        message: result.status === "conflict" ? "Saved budget or copy source changed. Load saved values, compare, and explicitly rebase your draft." : result.message })
      else this.patch(selected, { write: { ...write, status: "uncertain" }, message: "The save outcome is unknown. Check this exact operation before another save; do not replay it." })
    } catch { this.patch(selected, { write: { ...write, status: "uncertain" }, message: "The save could not be verified. Check its saved operation before continuing." }) }
  }
  reconcile = async (selected = this.state.month) => {
    const entry = this.entry(selected), write = entry.write
    if (!write || write.status !== "uncertain" || entry.reconciling) return
    this.patch(selected, { reconciling: true })
    try {
      const result = await this.api.operation(write.payload.operation_id)
      if (result.status === "ok" && result.value.status === "absent") {
        this.patch(selected, { write: null, reconciling: false, message: "This operation was not saved. Load the current budget before explicitly saving again." })
        await this.load(selected)
      } else if (result.status === "ok" && result.value.receipt &&
          receiptMatches(result.value.receipt, write.payload, await payloadHash(write.payload))) {
        this.acknowledge(selected, write, parseBudget(result.value.receipt.result))
      } else this.patch(selected, { reconciling: false, message: "This exact save is still unverified. The save lock remains; retry checking saved state." })
    } catch { this.patch(selected, { reconciling: false, message: "Could not check saved state. The unresolved save remains locked." }) }
  }
}
