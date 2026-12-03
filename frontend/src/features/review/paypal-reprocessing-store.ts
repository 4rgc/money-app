import { createPayPalReprocessingClient, reprocessingReceiptMatches, type ReprocessingPayload,
  type ReprocessingPreview, type ReprocessingReceipt, type ReprocessingResult } from "../../lib/api/paypal-reprocessing-client.ts"
import { workspaceIdentity } from "../../lib/api/workspace.ts"
import { payloadHash } from "../../lib/api/planning.ts"
import { acquireLedgerWrite, releaseLedgerWrite } from "../../lib/state/ledger-write-lock.ts"

type Entry = { preview: ReprocessingPreview | null; loading: boolean; confirmed: boolean; message: string }
type Write = { preview: ReprocessingPreview; payload: ReprocessingPayload; hash: string; status: "pending" | "uncertain" }
type State = { entries: Record<string, Entry>; write: Write | null; checking: boolean; message: string; result: ReprocessingResult | null }
type Api = ReturnType<typeof createPayPalReprocessingClient>
const empty = (): Entry => ({ preview: null, loading: false, confirmed: false, message: "" })

export class PayPalReprocessingStore {
  private state: State = { entries: {}, write: null, checking: false, message: "", result: null }
  private api: Api
  private workspace: () => string | null
  private listeners = new Set<() => void>()
  private requests = new Map<string, number>()
  constructor(api = createPayPalReprocessingClient(), workspace = workspaceIdentity) { this.api = api; this.workspace = workspace }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private patch(next: Partial<State>) { this.state = { ...this.state, ...next }; this.listeners.forEach(listener => listener()) }
  entry = (id: string): Entry => this.state.entries[id] ?? empty()
  private update(id: string, next: Partial<Entry>) { this.patch({ entries: { ...this.state.entries, [id]: { ...this.entry(id), ...next } } }) }
  preview = async (id: string) => {
    if (this.state.write) return
    const workspace = this.workspace()
    if (!workspace) { this.update(id, { message: "Identify the current workspace before re-evaluation." }); return }
    const request = (this.requests.get(id) ?? 0) + 1
    this.requests.set(id, request)
    this.update(id, { preview: null, confirmed: false, loading: true, message: "" })
    try {
      const result = await this.api.preview([id], workspace)
      if (this.requests.get(id) !== request) return
      this.update(id, result.status === "ok" && workspace === this.workspace()
        ? { preview: result.value, loading: false }
        : { loading: false, message: "Re-evaluation preview unavailable, stale or protected. Reload retained evidence and preview again; no reprocessing was saved." })
    } catch {
      if (this.requests.get(id) === request) this.update(id, { loading: false, message: "Could not preview re-evaluation. Retry after checking the local service." })
    }
  }
  confirm = (id: string, confirmed: boolean) => { if (!this.state.write && this.entry(id).preview) this.update(id, { confirmed }) }
  cancel = (id: string) => {
    if (this.state.write) return
    this.requests.set(id, (this.requests.get(id) ?? 0) + 1)
    this.update(id, { preview: null, confirmed: false, loading: false, message: "" })
  }
  apply = async (id: string) => {
    const entry = this.entry(id), preview = entry.preview
    if (this.state.write || !preview || !entry.confirmed || entry.loading) return
    if (this.workspace() !== preview.workspace_id) { this.update(id, { message: "The workspace changed. Reload this app before re-evaluation." }); return }
    const identifier = crypto.randomUUID().replaceAll("-", "")
    if (!acquireLedgerWrite(identifier)) { this.update(id, { message: "Another financial write must finish or be reconciled first." }); return }
    const payload: ReprocessingPayload = { group_ids: [...preview.group_ids], interpretation_version: preview.interpretation_version,
      preview_token: preview.preview_token, operation_id: identifier, confirm: true }
    const write: Write = { preview, payload, hash: "", status: "pending" }
    this.patch({ write, result: null, message: "Re-evaluating the explicitly confirmed retained evidence…" })
    try {
      write.hash = await payloadHash(payload)
      const result = await this.api.apply(preview, payload)
      if (result.status === "ok" && reprocessingReceiptMatches(result.value, preview, payload, write.hash)) this.saved(write, result.value)
      else if (result.status === "conflict" || result.status === "rejected") {
        releaseLedgerWrite(identifier)
        this.patch({ write: null, message: "Re-evaluation was not accepted. Its baseline changed or a protected decision conflicts. Reload evidence and preview again." })
        this.cancel(id)
      } else this.patch({ write: { ...write, status: "uncertain" }, message: "Re-evaluation outcome unknown. Check the exact operation; it will not be replayed." })
    } catch {
      this.patch({ write: { ...write, status: "uncertain" }, message: "Re-evaluation outcome unknown. Check the exact operation before making another financial change." })
    }
  }
  private saved(write: Write, receipt: ReprocessingReceipt) {
    releaseLedgerWrite(write.payload.operation_id)
    this.patch({ write: null, result: receipt.result, message: `Re-evaluation saved: ${receipt.result.resolved} resolved; ${receipt.result.remaining} still unresolved in the requested scope.` })
    for (const id of write.payload.group_ids) this.cancel(id)
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("ledger-transactions-updated"))
      window.dispatchEvent(new CustomEvent("paypal-reprocessed", { detail: write.payload.group_ids }))
    }
  }
  reconcile = async () => {
    const write = this.state.write
    if (!write || write.status !== "uncertain" || this.state.checking) return
    if (this.workspace() !== write.preview.workspace_id) { this.patch({ message: "Workspace changed. Reload this app; an old-workspace receipt cannot unlock this request." }); return }
    this.patch({ checking: true })
    try {
      const result = await this.api.operation(write.payload.operation_id)
      if (result.status === "ok" && result.value.status === "saved" &&
          reprocessingReceiptMatches(result.value.receipt, write.preview, write.payload, write.hash)) this.saved(write, result.value.receipt)
      else if (result.status === "ok" && result.value.status === "absent") {
        releaseLedgerWrite(write.payload.operation_id)
        this.patch({ write: null, message: "The exact re-evaluation operation was not saved. Reload evidence before an explicit new preview and confirmation." })
        for (const id of write.payload.group_ids) this.cancel(id)
      } else this.patch({ message: "Could not verify this exact scope, policy and operation. Re-evaluation remains locked and will not be replayed." })
    } catch { this.patch({ message: "Could not check the exact re-evaluation operation. It remains locked." }) }
    finally { this.patch({ checking: false }) }
  }
}

export const paypalReprocessingStore = new PayPalReprocessingStore()
