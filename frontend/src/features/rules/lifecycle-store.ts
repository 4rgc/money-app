import { createRuleLifecycleClient } from "../../lib/api/rule-lifecycle-client.ts"
import { deleteReceiptMatches, type DeletePayload, type RuleScope, type RuleTransactions, type RuleView } from "../../lib/api/rule-lifecycle.ts"
import { payloadHash } from "../../lib/api/planning.ts"
import { acquireLedgerWrite, releaseLedgerWrite } from "../../lib/state/ledger-write-lock.ts"

type Api = ReturnType<typeof createRuleLifecycleClient>
type Preview = { preview_token: string; impacts: { pending: number; derived: number; protected: number } }
type Entry = { page: RuleTransactions | null; view: RuleView; offset: number; loading: boolean; message: string;
  preview: Preview | null; previewing: boolean; confirmed: boolean; deleteMessage: string }
type Write = { scope: RuleScope; payload: DeletePayload; hash: string; status: "pending" | "uncertain" }
type State = { entries: Record<string, Entry>; write: Write | null; checking: boolean; message: string; saved: RuleScope | null }
const empty = (): Entry => ({ page: null, view: "applied", offset: 0, loading: false, message: "",
  preview: null, previewing: false, confirmed: false, deleteMessage: "" })
const key = (scope: RuleScope) => `${scope.rule_kind}:${scope.source}:${scope.source_hash ?? ""}:${scope.rule_id}:${scope.revision}`

export class RuleLifecycleStore {
  private state: State = { entries: {}, write: null, checking: false, message: "", saved: null }
  private listeners = new Set<() => void>()
  private reads = new Map<string, number>()
  private previews = new Map<string, number>()
  private api: Api
  constructor(api = createRuleLifecycleClient()) { this.api = api }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private patch(next: Partial<State>) { this.state = { ...this.state, ...next }; this.listeners.forEach(listener => listener()) }
  entry = (scope: RuleScope): Entry => this.state.entries[key(scope)] ?? empty()
  private update(scope: RuleScope, next: Partial<Entry>) {
    this.patch({ entries: { ...this.state.entries, [key(scope)]: { ...this.entry(scope), ...next } } })
  }
  load = async (scope: RuleScope, view = this.entry(scope).view, offset = this.entry(scope).offset, refresh = false) => {
    const id = key(scope), request = (this.reads.get(id) ?? 0) + 1
    this.reads.set(id, request)
    const previous = this.entry(scope).page
    const snapshot = !refresh && previous?.view === view ? previous.snapshot_id : undefined
    this.update(scope, { loading: true, view, offset, message: "" })
    try {
      const result = await this.api.transactions(scope, view, offset, snapshot)
      if (this.reads.get(id) !== request) return
      if (result.status === "ok") this.update(scope, { page: result.value, loading: false })
      else this.update(scope, { loading: false, message: result.status === "aborted" ? "Inspection took too long. Refresh this view." : `${result.message} Refresh this view before continuing.` })
    } catch {
      if (this.reads.get(id) === request) this.update(scope, { loading: false, message: "Could not load rule evidence. Refresh this view." })
    }
  }
  preview = async (scope: RuleScope) => {
    if (this.state.write) return
    const id = key(scope), request = (this.previews.get(id) ?? 0) + 1
    this.previews.set(id, request)
    this.update(scope, { preview: null, previewing: true, confirmed: false, deleteMessage: "" })
    try {
      const result = await this.api.preview(scope)
      if (this.previews.get(id) !== request) return
      this.update(scope, result.status === "ok"
        ? { preview: result.value, previewing: false }
        : { previewing: false, deleteMessage: "Deletion preview unavailable or stale. Reload Rules and preview again. No deletion was submitted." })
    } catch {
      if (this.previews.get(id) === request) this.update(scope, { previewing: false, deleteMessage: "Could not prepare deletion. Reload Rules and preview again." })
    }
  }
  confirm = (scope: RuleScope, confirmed: boolean) => {
    if (!this.state.write && this.entry(scope).preview) this.update(scope, { confirmed })
  }
  cancel = (scope: RuleScope) => {
    if (this.state.write) return
    const id = key(scope)
    this.previews.set(id, (this.previews.get(id) ?? 0) + 1)
    this.update(scope, { preview: null, previewing: false, confirmed: false, deleteMessage: "" })
  }
  remove = async (scope: RuleScope) => {
    const entry = this.entry(scope)
    if (this.state.write || !entry.preview || !entry.confirmed || entry.previewing) return
    const identifier = crypto.randomUUID().replaceAll("-", "")
    if (!acquireLedgerWrite(identifier)) {
      this.update(scope, { deleteMessage: "Another financial write needs to finish or be reconciled first." })
      return
    }
    const payload: DeletePayload = { rule_id: scope.rule_id, revision: scope.revision, action: "delete",
      preview_token: entry.preview.preview_token, operation_id: identifier,
      ...(scope.rule_kind === "category" ? { source: scope.source } : {}) }
    const write: Write = { scope: { ...scope }, payload, hash: "", status: "pending" }
    this.patch({ write, message: "Deleting the previewed rule…" })
    try {
      write.hash = await payloadHash(payload)
      const result = await this.api.remove(scope, payload)
      if (result.status === "ok" && deleteReceiptMatches(result.value, scope, payload, write.hash)) {
        this.saved(write)
      } else if (result.status === "conflict" || result.status === "rejected") {
        releaseLedgerWrite(identifier)
        this.patch({ write: null, message: "Deletion was not accepted. Reload Rules and preview the current revision before confirming again." })
        this.cancel(scope)
      } else this.patch({ write: { ...write, status: "uncertain" }, message: "Deletion outcome unknown. Check the exact operation before making another change. Deletion will not be replayed." })
    } catch {
      this.patch({ write: { ...write, status: "uncertain" }, message: "Deletion outcome unknown. Check the exact operation; do not submit it again." })
    }
  }
  private saved(write: Write) {
    releaseLedgerWrite(write.payload.operation_id)
    this.patch({ write: null, saved: write.scope, message: "Rule deleted. Audit history and protected decisions are retained." })
    this.cancel(write.scope)
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("ledger-transactions-updated"))
      window.dispatchEvent(new CustomEvent("rules-lifecycle-updated", { detail: write.scope }))
    }
  }
  reconcile = async () => {
    const write = this.state.write
    if (!write || write.status !== "uncertain" || this.state.checking) return
    this.patch({ checking: true })
    try {
      const result = await this.api.operation(write.payload.operation_id)
      if (result.status === "ok" && result.value.status === "saved" &&
          deleteReceiptMatches(result.value.receipt, write.scope, write.payload, write.hash)) this.saved(write)
      else if (result.status === "ok" && result.value.status === "absent") {
        releaseLedgerWrite(write.payload.operation_id)
        this.patch({ write: null, message: "The exact deletion operation was not saved. Reload Rules and preview again before an explicit new attempt." })
        this.cancel(write.scope)
      } else this.patch({ message: "Could not verify this exact deletion. The operation remains locked and will not be replayed." })
    } catch {
      this.patch({ message: "Could not check the exact deletion operation. It remains locked." })
    } finally { this.patch({ checking: false }) }
  }
}

export const ruleLifecycleStore = new RuleLifecycleStore()
