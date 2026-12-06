import { createCurrencyMatchingClient, type CurrencyMatchingClient } from "../../../lib/api/currency-matching-client.ts"
import { categoryReceiptMatches, type CategoryPayload, type NativePurchase } from "../../../lib/api/currency-matching.ts"
import { workspaceIdentity } from "../../../lib/api/workspace.ts"
import { payloadHash } from "../../../lib/api/planning.ts"
import { acquireLedgerWrite, releaseLedgerWrite } from "../../../lib/state/ledger-write-lock.ts"
import { currencyMatchStore } from "./store.ts"

export type CategoryWrite = { key: string; payload: CategoryPayload; hash: string; status: "pending" | "uncertain"; purchase: NativePurchase }
type State = { drafts: Record<string, string>; write: CategoryWrite | null; checking: boolean; message: string; savedKey: string | null }

export class NativeCategoryStore {
  private state: State = { drafts: {}, write: null, checking: false, message: "", savedKey: null }
  private listeners = new Set<() => void>()
  private api: CurrencyMatchingClient
  private workspace: () => string | null
  private onSaved: (key: string) => void
  constructor(api: CurrencyMatchingClient = createCurrencyMatchingClient(), workspace: () => string | null = workspaceIdentity, onSaved: (key: string) => void = key => { void currencyMatchStore.reloadPurchase(key) }) {
    this.api = api; this.workspace = workspace; this.onSaved = onSaved
  }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private patch(next: Partial<State>) { this.state = { ...this.state, ...next }; this.listeners.forEach(listener => listener()) }
  edit = (key: string, category: string) => { this.patch({ drafts: { ...this.state.drafts, [key]: category }, message: "", savedKey: null }) }
  discard = (key: string) => {
    if (this.state.write?.key === key) return
    const drafts = { ...this.state.drafts }; delete drafts[key]; this.patch({ drafts })
  }
  save = async (key: string, purchase: NativePurchase) => {
    const category = this.state.drafts[key], workspace = this.workspace()
    if (!category || !workspace || this.state.write) return
    const operation_id = crypto.randomUUID().replaceAll("-", "")
    if (!acquireLedgerWrite(operation_id)) { this.patch({ message: "Another financial write must finish or be checked first." }); return }
    const payload: CategoryPayload = { group_id: purchase.group_id, event_key: purchase.event_key,
      expected_review_version: purchase.review_version, category, irregular: purchase.irregular, group_name: purchase.group_name, operation_id }
    const write: CategoryWrite = { key, payload, hash: "", status: "pending", purchase }
    this.patch({ write, message: "Saving this purchase's category…", savedKey: null })
    try {
      write.hash = await payloadHash(payload)
      const result = await this.api.saveCategory(payload, workspace)
      if (result.status === "ok" && categoryReceiptMatches(result.value, payload, write.hash, workspace)) this.done(write, true)
      else if (result.status === "conflict" || result.status === "rejected")
        this.done(write, false, "This purchase changed since you opened it, so the category was not saved. Reload the list and choose again.")
      else this.patch({ write: { ...write, status: "uncertain" }, message: "The category save has an unknown outcome. Check the exact operation. It will not be replayed." })
    } catch {
      this.patch({ write: { ...write, status: "uncertain" }, message: "The category save has an unknown outcome. Check the exact operation. It will not be replayed." })
    }
  }
  private done(write: CategoryWrite, saved: boolean, message = "") {
    releaseLedgerWrite(write.payload.operation_id)
    const drafts = { ...this.state.drafts }
    if (saved || message) delete drafts[write.key]
    this.patch({ write: null, drafts, message: saved ? `Saved ${write.payload.category} for ${write.purchase.description}. No rule was learned.` : message,
      savedKey: saved ? write.key : null })
    this.onSaved(write.key)
    if (saved && typeof window !== "undefined") window.dispatchEvent(new Event("ledger-transactions-updated"))
  }
  reconcile = async () => {
    const write = this.state.write, workspace = this.workspace()
    if (!write || write.status !== "uncertain" || this.state.checking || workspace === null) return
    this.patch({ checking: true })
    try {
      const result = await this.api.categoryOperation(write.payload.operation_id, workspace)
      if (result.status === "ok" && result.value.status === "saved" &&
          categoryReceiptMatches(result.value.receipt, write.payload, write.hash, workspace)) this.done(write, true)
      else if (result.status === "ok" && result.value.status === "absent")
        this.done(write, false, "The server has no record of that save, so nothing changed. Choose the category again to retry.")
      else this.patch({ message: "That operation could not be verified against what you chose. Financial changes stay locked." })
    } catch { this.patch({ message: "The operation could not be checked. Financial changes stay locked." }) }
    finally { this.patch({ checking: false }) }
  }
}
export const nativeCategoryStore = new NativeCategoryStore()
