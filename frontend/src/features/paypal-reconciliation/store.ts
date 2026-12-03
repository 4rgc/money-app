import { createReconciliationClient, receiptMatches, type ReconciliationPreview,
  type ReconciliationPayload } from "../../lib/api/paypal-reconciliation.ts"
import { workspaceIdentity } from "../../lib/api/workspace.ts"
import { payloadHash } from "../../lib/api/planning.ts"
import { acquireLedgerWrite, ledgerWriteBusy, releaseLedgerWrite } from "../../lib/state/ledger-write-lock.ts"

type Api = ReturnType<typeof createReconciliationClient>
type Inventory = Extract<Awaited<ReturnType<Api["inventory"]>>, { status: "ok" }>["value"]
type Write = { preview: ReconciliationPreview; payload: ReconciliationPayload; hash: string; status: "pending" | "uncertain" }
type State = { inventory: Inventory | null; loading: boolean; stale: boolean; error: string;
  selected: number | null; includeManual: boolean; remember: boolean; preview: ReconciliationPreview | null;
  previewing: boolean; confirmed: boolean; message: string; write: Write | null; checking: boolean }

export class ReconciliationStore {
  private state: State = { inventory: null, loading: false, stale: false, error: "", selected: null,
    includeManual: false, remember: false, preview: null, previewing: false, confirmed: false,
    message: "", write: null, checking: false }
  private listeners = new Set<() => void>()
  private reads = 0
  private previews = 0
  private api: Api
  private workspace: () => string | null
  constructor(api: Api = createReconciliationClient(), workspace = workspaceIdentity) {
    this.api = api; this.workspace = workspace
  }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private patch(next: Partial<State>) { this.state = { ...this.state, ...next }; this.listeners.forEach(listener => listener()) }
  load = async (offset = 0) => {
    if (this.state.write) return
    const workspace = this.workspace()
    if (!workspace) return
    const generation = ++this.reads
    this.previews++
    this.patch({ loading: true, stale: !!this.state.inventory, error: "", preview: null, confirmed: false, previewing: false })
    try {
      const result = await this.api.inventory(offset, workspace, offset ? this.state.inventory?.snapshot_id : undefined)
      if (generation !== this.reads) return
      if (result.status === "ok" && this.workspace() === workspace) this.patch({ inventory: result.value, stale: false, loading: false })
      else this.patch({ loading: false, stale: true, error: "Inventory could not be verified. Reload the first page; retained rows are stale." })
    } catch {
      if (generation === this.reads) this.patch({ loading: false, stale: true, error: "Could not load reconciliation inventory. Retry the first page." })
    }
  }
  select = (id: number) => {
    if (ledgerWriteBusy() || this.state.loading || this.state.stale) return
    this.previews++
    this.patch({ selected: id, includeManual: false, remember: false, preview: null,
      previewing: false, confirmed: false, message: "" })
  }
  options = (includeManual: boolean, remember: boolean) => {
    if (this.state.write) return
    this.previews++
    this.patch({ includeManual, remember, preview: null, previewing: false, confirmed: false, message: "" })
  }
  preview = async () => {
    const { selected, includeManual, remember, stale } = this.state, workspace = this.workspace()
    if (!selected || !workspace || stale || ledgerWriteBusy()) return
    const generation = ++this.previews
    this.patch({ previewing: true, preview: null, confirmed: false, message: "" })
    try {
      const result = await this.api.preview(selected, includeManual, remember, workspace)
      if (generation !== this.previews) return
      if (result.status === "ok" && this.workspace() === workspace) {
        if ("blocked" in result.value) this.patch({ previewing: false, message: `${result.value.reason} Nothing was saved.` })
        else this.patch({ preview: result.value, previewing: false })
      }
      else this.patch({ previewing: false, message: "Preview refused or unavailable. Review manual consent, category, linked decisions and future-rule conflicts; reload inventory before retrying. Nothing was saved." })
    } catch {
      if (generation === this.previews) this.patch({ previewing: false, message: "Could not preview this correction. Nothing was saved; reload inventory and retry." })
    }
  }
  cancel = () => {
    if (this.state.write) return
    this.previews++
    this.patch({ preview: null, previewing: false, confirmed: false })
  }
  confirm = (confirmed: boolean) => { if (!this.state.write) this.patch({ confirmed }) }
  apply = async () => {
    const expected = this.state.preview
    if (!expected || !this.state.confirmed || this.state.write) return
    if (this.workspace() !== expected.workspace_id) { this.patch({ message: "Workspace changed. Reload this app before reconciling." }); return }
    const operation_id = crypto.randomUUID().replaceAll("-", "")
    if (!acquireLedgerWrite(operation_id)) return
    const payload: ReconciliationPayload = { bank_id: expected.bank.id, include_manual: expected.include_manual,
      remember: expected.remember, preview_token: expected.preview_token, operation_id, confirm: true }
    const write: Write = { preview: expected, payload, hash: "", status: "pending" }
    this.patch({ write, message: "Saving the confirmed bank and merchant correction…" })
    try {
      write.hash = await payloadHash(payload)
      const result = await this.api.apply(expected, payload)
      if (result.status === "ok" && receiptMatches(result.value, expected, payload, write.hash)) this.finish(write, true)
      else if (result.status === "conflict" || result.status === "rejected") this.finish(write, false, "Correction not accepted. The baseline changed or a decision conflicts. Reload and preview again.")
      else this.patch({ write: { ...write, status: "uncertain" }, message: "Reconciliation outcome unknown. Check the exact operation before another financial change; this write will not be replayed." })
    } catch {
      this.patch({ write: { ...write, status: "uncertain" }, message: "Reconciliation outcome unknown. Check the exact operation; it will not be replayed." })
    }
  }
  private finish(write: Write, saved: boolean, message?: string) {
    releaseLedgerWrite(write.payload.operation_id)
    this.previews++
    this.patch({ write: null, preview: null, confirmed: false, stale: true,
      message: message ?? `Reconciliation saved. The bank funding is excluded; the merchant purchase counts once in ${write.preview.merchant_after.category}. Reload inventory to review remaining charges.` })
    if (saved && typeof window !== "undefined") window.dispatchEvent(new Event("ledger-transactions-updated"))
  }
  reconcile = async () => {
    const write = this.state.write
    if (!write || write.status !== "uncertain" || this.state.checking) return
    if (this.workspace() !== write.preview.workspace_id) { this.patch({ message: "Workspace changed. Reload this app; old receipts cannot unlock restored data." }); return }
    this.patch({ checking: true })
    try {
      const result = await this.api.operation(write.payload.operation_id, write.preview.workspace_id)
      if (result.status === "ok" && result.value.status === "saved" &&
          receiptMatches(result.value.receipt, write.preview, write.payload, write.hash)) this.finish(write, true)
      else if (result.status === "ok" && result.value.status === "absent")
        this.finish(write, false, "The exact operation was not saved. Reload inventory for a fresh explicit preview; nothing will be replayed.")
      else this.patch({ message: "Could not verify the exact reconciliation receipt. Financial changes remain locked." })
    } catch { this.patch({ message: "Could not check the exact operation. Financial changes remain locked." }) }
    finally { this.patch({ checking: false }) }
  }
}

export const reconciliationStore = new ReconciliationStore()
