import { createApiClient } from "../../lib/api/client.ts"
import { canonicalCategories } from "../../lib/api/categorization.ts"
import type { PurchaseSave, PurchaseState, ReviewTransaction } from "../../lib/api/review-transactions.ts"

type Api = Pick<ReturnType<typeof createApiClient>, "savePurchaseCategory" | "purchaseCategoryState">
type Draft = { category: string; baseline: number; generation: number; groupId: string; revision: number }
type Operation = {
  request: PurchaseSave; row: ReviewTransaction; generation: number
  status: "pending" | "uncertain" | "conflict" | "refresh"
  outcome?: "saved" | "discarded"
}
export type PurchaseSessionState = {
  rows: Record<number, ReviewTransaction>; drafts: Record<number, Draft>
  operation: Operation | null; comparison: PurchaseState | null; message: string
  refreshToken: number; reloading: boolean
}
type Gate = { acquire(): boolean; release(): void; changed(groupId: string): void }
const openGate: Gate = { acquire: () => true, release: () => {}, changed: () => {} }

export class ReviewPurchaseStore {
  private state: PurchaseSessionState = {
    rows: {}, drafts: {}, operation: null, comparison: null, message: "", refreshToken: 0, reloading: false,
  }
  private listeners = new Set<() => void>()
  private api: Api
  private gate: Gate
  constructor(api: Api = createApiClient(), gate: Gate = openGate) { this.api = api; this.gate = gate }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private patch(update: Partial<PurchaseSessionState>) {
    this.state = { ...this.state, ...update }; this.listeners.forEach(listener => listener())
  }
  edit(row: ReviewTransaction, groupId: string, revision: number, category: string) {
    if (!canonicalCategories.some(value => value === category)) return
    const old = this.state.drafts[row.id]
    this.patch({
      rows: { ...this.state.rows, [row.id]: row },
      drafts: { ...this.state.drafts, [row.id]: {
        category, baseline: old?.baseline ?? row.review_version,
        generation: (old?.generation ?? 0) + 1, groupId, revision: old?.revision ?? revision,
      } },
    })
  }
  discard(id: number) {
    if (this.state.operation?.request.transaction_id === id) return
    const drafts = { ...this.state.drafts }; delete drafts[id]; this.patch({ drafts })
  }
  async save(row: ReviewTransaction, groupId: string, revision: number) {
    const draft = this.state.drafts[row.id]
    if (!draft || this.state.operation || !this.gate.acquire()) return
    const request: PurchaseSave = {
      group_id: groupId, revision, transaction_id: row.id, review_version: draft.baseline,
      category: draft.category, operation_id: crypto.randomUUID().replaceAll("-", ""),
    }
    const operation: Operation = { request, row: { ...row }, generation: draft.generation, status: "pending" }
    this.patch({ operation, comparison: null, message: "Saving this transaction's category…" })
    try {
      const result = await this.api.savePurchaseCategory(request)
      if (result.status === "ok" && this.matches(operation, result.value)) this.acknowledge(operation, result.value)
      else if (result.status === "conflict") this.patch({
        operation: { ...operation, status: "conflict" },
        message: "This purchase or its group changed. Your category choice is retained. Load saved state before deciding what to keep.",
      })
      else if (result.status === "rejected") {
        this.gate.release(); this.patch({ operation: null, message: result.message })
      } else this.unknown(operation)
    } catch { this.unknown(operation) }
  }
  private matches(operation: Operation, saved: PurchaseState) {
    const request = operation.request
    return saved.transaction_id === request.transaction_id && saved.operation_id === request.operation_id &&
      saved.review_version === request.review_version + 1 && saved.category === request.category &&
      saved.kind === operation.row.kind && saved.manual_override
  }
  private acknowledge(operation: Operation, saved: PurchaseState) {
    const id = operation.row.id, drafts = { ...this.state.drafts }
    if (drafts[id]?.generation === operation.generation) delete drafts[id]
    // Keep later choices visible even when this purchase leaves the group's membership.
    this.gate.changed(operation.request.group_id)
    this.patch({
      drafts, rows: { ...this.state.rows, [id]: { ...operation.row, ...saved, id } },
      operation: { ...operation, status: "refresh", outcome: "saved" }, comparison: null,
      refreshToken: this.state.refreshToken + 1,
      message: "Category saved for this transaction only. Reloading the remaining group; no rule was learned.",
    })
  }
  private unknown(operation: Operation) {
    this.patch({ operation: { ...operation, status: "uncertain" },
      message: "The category save outcome is unknown. Group confirmation is blocked. Load saved state; the request will not be replayed." })
  }
  completeRefresh(token: number) {
    if (token !== this.state.refreshToken || this.state.operation?.status !== "refresh") return
    const discarded = this.state.operation.outcome === "discarded"
    this.gate.release()
    this.patch({ operation: null, message: discarded
      ? "Your conflicting correction was discarded; the saved category was not changed. If the group still contains changed purchases, run local categorization to rebuild it."
      : "Category saved for this transaction only. No rule was learned." })
  }
  async reloadSaved() {
    const operation = this.state.operation
    if (!operation || this.state.reloading || operation.status === "pending" || operation.status === "refresh") return
    this.patch({ reloading: true })
    try {
      const result = await this.api.purchaseCategoryState(operation.request.transaction_id)
      if (this.state.operation !== operation) return
      if (result.status === "ok") {
        if (operation.status === "uncertain" && this.matches(operation, result.value)) this.acknowledge(operation, result.value)
        else this.patch({
          comparison: result.value,
          message: operation.status === "uncertain"
            ? "The saved state does not prove this save succeeded. The request was not replayed; group confirmation remains blocked."
            : "Saved state loaded. Compare it with your retained choice. Discard the conflicting correction to resume group review, or edit the purchase in Transactions.",
        })
      } else this.patch({ message: "Could not load saved state. Your choice and save lock are retained." })
    } catch {
      this.patch({ message: "Could not load saved state. Your choice and save lock are retained." })
    } finally { this.patch({ reloading: false }) }
  }
  discardConflict() {
    const operation = this.state.operation
    if (operation?.status !== "conflict" || !this.state.comparison) return
    const drafts = { ...this.state.drafts }; delete drafts[operation.row.id]
    this.gate.changed(operation.request.group_id)
    this.patch({ drafts, operation: { ...operation, status: "refresh", outcome: "discarded" },
      refreshToken: this.state.refreshToken + 1, message: "Conflicting correction discarded. Reloading the queue." })
  }
}
