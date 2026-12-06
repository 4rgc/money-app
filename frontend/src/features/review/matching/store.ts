import { createCurrencyMatchingClient, type CurrencyMatchingClient } from "../../../lib/api/currency-matching-client.ts"
import { chargeIdentity, purchaseKey, type Candidates, type CandidateItem, type MatchFields, type MatchPayload,
  type MatchPreview, type MatchResult, type NativePurchase, type NativePurchasePage, type PurchaseFilter } from "../../../lib/api/currency-matching.ts"
import { matchReceiptMatches } from "../../../lib/api/currency-matching.ts"
import { workspaceIdentity } from "../../../lib/api/workspace.ts"
import { payloadHash } from "../../../lib/api/planning.ts"
import { acquireLedgerWrite, ledgerWriteBusy, releaseLedgerWrite } from "../../../lib/state/ledger-write-lock.ts"

export type Intent = { source_id: number | null; transaction_id: number | null; label: string; identity: string }
export type Entry = {
  purchase: NativePurchase | null
  candidates: Candidates | null; loading: boolean; error: string; refreshed: boolean
  intent: Intent | null; includeProtected: boolean
  preview: MatchPreview | null; previewing: boolean; confirmed: boolean
  message: string; saved: MatchResult | null
}
export type Write = { key: string; fields: MatchFields; preview: MatchPreview; payload: MatchPayload; hash: string; status: "pending" | "uncertain" }
type ListState = { filter: PurchaseFilter; offset: number; page: NativePurchasePage | null; loading: boolean; error: string }
type State = { entries: Record<string, Entry>; list: ListState; current: string | null; write: Write | null; checking: boolean; message: string }

const emptyEntry = (): Entry => ({ purchase: null, candidates: null, loading: false, error: "", refreshed: false, intent: null,
  includeProtected: false, preview: null, previewing: false, confirmed: false, message: "", saved: null })
export const purchasesPerPage = 20
const scanLimit = 100, scanPages = 10

export class CurrencyMatchStore {
  private state: State = { entries: {}, list: { filter: "matching_needed", offset: 0, page: null, loading: false, error: "" },
    current: null, write: null, checking: false, message: "" }
  private listeners = new Set<() => void>()
  private reads = new Map<string, number>()
  private previews = new Map<string, number>()
  private listRead = 0
  private api: CurrencyMatchingClient
  private workspace: () => string | null
  constructor(api: CurrencyMatchingClient = createCurrencyMatchingClient(), workspace: () => string | null = workspaceIdentity) {
    this.api = api; this.workspace = workspace
  }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private patch(next: Partial<State>) { this.state = { ...this.state, ...next }; this.listeners.forEach(listener => listener()) }
  entry = (key: string): Entry => this.state.entries[key] ?? emptyEntry()
  private update(key: string, next: Partial<Entry>) {
    this.patch({ entries: { ...this.state.entries, [key]: { ...this.entry(key), ...next } } })
  }
  private bump(map: Map<string, number>, key: string) { const next = (map.get(key) ?? 0) + 1; map.set(key, next); return next }

  loadList = async (filter: PurchaseFilter = this.state.list.filter, offset = 0) => {
    const generation = ++this.listRead
    this.patch({ list: { ...this.state.list, filter, offset, loading: true, error: "" } })
    try {
      const result = await this.api.purchases(filter, offset, this.workspace(), purchasesPerPage)
      if (generation !== this.listRead) return
      if (result.status === "ok") this.patch({ list: { filter, offset, page: result.value, loading: false, error: "" } })
      else this.patch({ list: { ...this.state.list, loading: false, error: "The PayPal purchase list could not be loaded. Retry to read the current state." } })
    } catch {
      if (generation === this.listRead) this.patch({ list: { ...this.state.list, loading: false, error: "The PayPal purchase list could not be loaded. Retry to read the current state." } })
    }
  }

  private async find(key: string): Promise<NativePurchase | null> {
    for (let page = 0; page < scanPages; page++) {
      const result = await this.api.purchases("all", page * scanLimit, this.workspace(), scanLimit)
      if (result.status !== "ok") return null
      const found = result.value.items.find(item => purchaseKey(item.group_id, item.event_key) === key)
      if (found) return found
      if ((page + 1) * scanLimit >= result.value.total) return null
    }
    return null
  }

  open = async (key: string, known?: NativePurchase) => {
    this.patch({ current: key })
    if (known) this.update(key, { purchase: known })
    else if (!this.entry(key).purchase) {
      try {
        const found = await this.find(key)
        if (this.state.current !== key) return
        if (found) this.update(key, { purchase: found })
        else this.update(key, { error: "This PayPal purchase is not in the current list. It may have been matched or removed. Reload the list." })
      } catch { this.update(key, { error: "This PayPal purchase could not be looked up. Retry." }) }
    }
    await this.refresh(key)
  }
  close = () => { this.patch({ current: null }) }
  reloadPurchase = async (key: string) => {
    try {
      const found = await this.find(key)
      if (found) this.update(key, { purchase: found })
    } catch { /* The list reload below reports its own failure. */ }
    void this.loadList()
  }
  purchasesInGroup = async (groupId: string): Promise<NativePurchase[] | null> => {
    const found: NativePurchase[] = []
    for (let page = 0; page < scanPages; page++) {
      const result = await this.api.purchases("all", page * scanLimit, this.workspace(), scanLimit)
      if (result.status !== "ok") return null
      found.push(...result.value.items.filter(item => item.group_id === groupId))
      if ((page + 1) * scanLimit >= result.value.total) return found
    }
    return found
  }

  refresh = async (key: string, offset = 0) => {
    const [group_id, event_key] = key.split(":")
    if (!group_id || !event_key) return
    const generation = this.bump(this.reads, key)
    const before = this.entry(key)
    this.update(key, { loading: true, error: "" })
    const snapshot = offset ? before.candidates?.snapshot_id : undefined
    try {
      const result = await this.api.candidates(group_id, event_key, offset, snapshot)
      if (generation !== this.reads.get(key)) return
      if (result.status === "ok") this.accept(key, result.value)
      else if (result.status === "conflict" && snapshot) {
        this.update(key, { loading: false, message: "The charges changed while you were paging. Showing the current first page." })
        await this.refresh(key, 0)
      } else this.update(key, { loading: false, error: "The current charges could not be loaded. The list on screen may be out of date. Retry before choosing." })
    } catch {
      if (generation === this.reads.get(key)) this.update(key, { loading: false, error: "The current charges could not be loaded. The list on screen may be out of date. Retry before choosing." })
    }
  }

  private accept(key: string, next: Candidates) {
    const entry = this.entry(key)
    const changed = !!entry.candidates && entry.candidates.snapshot_id !== next.snapshot_id
    const patch: Partial<Entry> = { candidates: next, loading: false, error: "", refreshed: true }
    let message = entry.message
    if (changed && !this.state.write) {
      this.bump(this.previews, key)
      if (entry.preview || entry.confirmed) {
        patch.preview = null; patch.confirmed = false; patch.previewing = false
        message = "The charges changed after you previewed. The earlier preview and confirmation were discarded. Review the list and preview again."
      }
    }
    const frozen = this.state.write?.key === key
    if (!frozen && entry.intent && next.offset === 0 && next.total <= next.items.length &&
        !next.items.some(item => chargeIdentity(item.charge) === entry.intent?.identity)) {
      patch.intent = null; patch.preview = null; patch.confirmed = false
      message = `${entry.intent.label} is no longer a candidate, so your choice was cleared.`
    }
    patch.message = message
    this.update(key, patch)
  }

  select = (key: string, item: CandidateItem, label: string) => {
    if (ledgerWriteBusy() || this.entry(key).loading) return
    this.bump(this.previews, key)
    this.update(key, { intent: { source_id: item.charge.source_id, transaction_id: item.charge.transaction_id, label, identity: chargeIdentity(item.charge) },
      includeProtected: false, preview: null, previewing: false, confirmed: false, message: "", saved: null })
  }
  clearSelection = (key: string) => {
    if (this.state.write) return
    this.bump(this.previews, key)
    this.update(key, { intent: null, includeProtected: false, preview: null, previewing: false, confirmed: false, message: "" })
  }
  consent = (key: string, includeProtected: boolean) => {
    if (this.state.write) return
    this.bump(this.previews, key)
    this.update(key, { includeProtected, preview: null, previewing: false, confirmed: false, message: "" })
  }

  preview = async (key: string) => {
    const entry = this.entry(key), workspace = this.workspace(), candidates = entry.candidates
    if (!entry.intent || !workspace || !candidates || entry.loading || ledgerWriteBusy()) return
    const [group_id, event_key] = key.split(":")
    const fields: MatchFields = { group_id, event_key, source_id: entry.intent.source_id, transaction_id: entry.intent.transaction_id,
      include_protected: entry.includeProtected }
    const generation = this.bump(this.previews, key)
    this.update(key, { previewing: true, preview: null, confirmed: false, message: "" })
    try {
      const result = await this.api.preview(fields, workspace)
      if (generation !== this.previews.get(key)) return
      if (result.status !== "ok" || this.workspace() !== workspace) {
        this.update(key, { previewing: false, message: "The preview was refused or could not be read. Nothing was saved. Refresh the charges and try again." })
      } else if ("blocked" in result.value) {
        this.update(key, { previewing: false, message: `${result.value.reason} Nothing was saved.` })
      } else if (result.value.snapshot_id !== this.entry(key).candidates?.snapshot_id) {
        this.update(key, { previewing: false, message: "The charges changed while the preview was being prepared, so it was discarded. Nothing was saved." })
        void this.refresh(key)
      } else this.update(key, { previewing: false, preview: result.value })
    } catch {
      if (generation === this.previews.get(key)) this.update(key, { previewing: false, message: "The preview could not be prepared. Nothing was saved. Retry." })
    }
  }
  cancelPreview = (key: string) => {
    if (this.state.write) return
    this.bump(this.previews, key)
    this.update(key, { preview: null, previewing: false, confirmed: false })
  }
  confirm = (key: string, confirmed: boolean) => {
    const entry = this.entry(key)
    if (this.state.write || !entry.preview) return
    if (confirmed && entry.preview.snapshot_id !== entry.candidates?.snapshot_id) return
    this.update(key, { confirmed })
  }

  apply = async (key: string) => {
    const entry = this.entry(key), preview = entry.preview, intent = entry.intent
    if (!preview || !intent || !entry.confirmed || this.state.write || entry.loading) return
    if (preview.snapshot_id !== entry.candidates?.snapshot_id) {
      this.update(key, { preview: null, confirmed: false, message: "The preview no longer matches the current charges. Preview again before confirming." })
      return
    }
    if (this.workspace() !== preview.workspace_id) { this.update(key, { message: "The workspace changed. Reload this app before matching." }); return }
    const operation_id = crypto.randomUUID().replaceAll("-", "")
    if (!acquireLedgerWrite(operation_id)) { this.update(key, { message: "Another financial write must finish or be checked first." }); return }
    const [group_id, event_key] = key.split(":")
    const fields: MatchFields = { group_id, event_key, source_id: intent.source_id, transaction_id: intent.transaction_id, include_protected: entry.includeProtected }
    const payload: MatchPayload = { ...fields, preview_token: preview.preview_token, operation_id, confirm: true }
    const write: Write = { key, fields, preview, payload, hash: "", status: "pending" }
    this.patch({ write, message: "Saving the confirmed match…" })
    try {
      write.hash = await payloadHash(payload)
      const result = await this.api.apply(preview, payload)
      if (result.status === "ok" && matchReceiptMatches(result.value, preview, payload, write.hash)) this.saved(write, result.value.result)
      else if (result.status === "conflict" || result.status === "rejected") this.refused(write)
      else this.patch({ write: { ...write, status: "uncertain" }, message: "The outcome of this match is unknown. Check the exact operation before any other financial change. It will not be replayed." })
    } catch {
      this.patch({ write: { ...write, status: "uncertain" }, message: "The outcome of this match is unknown. Check the exact operation before any other financial change. It will not be replayed." })
    }
  }
  private refused(write: Write) {
    releaseLedgerWrite(write.payload.operation_id)
    this.bump(this.previews, write.key)
    this.patch({ write: null, message: "" })
    this.update(write.key, { preview: null, confirmed: false,
      message: "This match was not accepted. A new import, a rule or rate change, or a protected decision changed after your preview. Nothing was saved. Review the current charges and preview again." })
    void this.refresh(write.key)
  }
  private saved(write: Write, result: MatchResult) {
    releaseLedgerWrite(write.payload.operation_id)
    this.bump(this.previews, write.key)
    this.patch({ write: null, message: "" })
    this.update(write.key, { preview: null, confirmed: false, intent: null, includeProtected: false, saved: result, message: "" })
    void this.refresh(write.key)
    void this.reloadPurchase(write.key)
    if (typeof window !== "undefined") window.dispatchEvent(new Event("ledger-transactions-updated"))
  }
  reconcile = async () => {
    const write = this.state.write
    if (!write || write.status !== "uncertain" || this.state.checking) return
    if (this.workspace() !== write.preview.workspace_id) { this.patch({ message: "The workspace changed. Reload this app. An old receipt cannot unlock restored data." }); return }
    this.patch({ checking: true })
    try {
      const result = await this.api.operation(write.payload.operation_id, write.preview.workspace_id)
      if (result.status === "ok" && result.value.status === "saved" &&
          matchReceiptMatches(result.value.receipt, write.preview, write.payload, write.hash)) this.saved(write, result.value.receipt.result)
      else if (result.status === "ok" && result.value.status === "absent") {
        releaseLedgerWrite(write.payload.operation_id)
        this.bump(this.previews, write.key)
        this.patch({ write: null, message: "" })
        this.update(write.key, { preview: null, confirmed: false,
          message: "The server has no record of that operation, so nothing was saved. Your choice is kept. Preview it again to continue." })
        void this.refresh(write.key)
      } else this.patch({ message: "That operation could not be verified against what you confirmed. Financial changes stay locked." })
    } catch { this.patch({ message: "The operation could not be checked. Financial changes stay locked." }) }
    finally { this.patch({ checking: false }) }
  }
}

export const currencyMatchStore = new CurrencyMatchStore()
