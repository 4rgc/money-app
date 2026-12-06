import type { Source } from "@/lib/api/categorization"
import type { ApiResult } from "@/lib/api/transport"
import { acquireLedgerWrite, ledgerWriteBusy, releaseLedgerWrite } from "../../lib/state/ledger-write-lock.ts"
import { desiredStateMatches, operationCompatible, workspaceKey, type Operation, type RulesApi, type RulesState, type Workspace } from "./model"

/** App-lifetime, in-memory state only. No browser storage or mutation replay. */
export class RulesSession {
  private state: RulesState = {
    source: "ledger", key: null, workspaces: {}, loading: false,
    stale: false, previewing: false, message: "", write: null,
    recovering: false, recoveryMessage: "",
  }
  private listeners = new Set<() => void>()
  private epoch = 0
  private loadId = 0
  private generation = 0
  // Synchronous guard covers the fingerprint check as well as the submitted POST.
  private applying = false
  private api: RulesApi
  constructor(api: RulesApi) {
    this.api = api
  }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private set(patch: Partial<RulesState>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach(listener => listener())
  }
  /** Also catches synchronous client validation throws, without losing a lock. */
  private async request<T>(call: () => Promise<ApiResult<T>>): Promise<ApiResult<T>> {
    try {
      return await call()
    } catch {
      return { status: "failed", message: "The local request could not be verified.", retryable: true }
    }
  }
  private sourceUnavailable() {
    this.invalidate()
    this.set({ stale: true, previewing: false, message: "The sample source changed or cannot be verified. The previous sample draft is retained separately. Reload rules before continuing." })
  }
  private workspace(): Workspace | undefined {
    return this.state.key ? this.state.workspaces[this.state.key] : undefined
  }
  private setWorkspace(key: string, workspace: Workspace) {
    this.set({ workspaces: { ...this.state.workspaces, [key]: workspace } })
  }
  private invalidate() {
    this.epoch++
    const workspaces = Object.fromEntries(Object.entries(this.state.workspaces).map(([key, workspace]) => [
      key, { ...workspace, drafts: Object.fromEntries(Object.entries(workspace.drafts).map(([id, draft]) => [
        id, { ...draft, preview: undefined },
      ])) },
    ]))
    this.set({ workspaces, previewing: false })
  }
  setSource = (source: Source) => {
    if (this.state.write?.status === "pending" || this.applying) return
    this.invalidate()
    this.loadId++
    this.set({ source, key: null, message: "", stale: false, loading: false })
    void this.load()
  }
  select = (selected: number) => {
    if (this.state.write?.status === "pending" || this.applying) return
    this.invalidate()
    const workspace = this.workspace()
    if (workspace && this.state.key) this.setWorkspace(this.state.key, { ...workspace, selected })
  }
  setSearch = (search: string) => {
    if (this.state.write?.status === "pending" || this.applying) return
    const workspace = this.workspace()
    if (workspace && this.state.key) this.setWorkspace(this.state.key, { ...workspace, search })
  }
  edit = (operation: Operation | null) => {
    if (this.state.write || this.applying || ledgerWriteBusy()) return
    this.invalidate()
    const workspace = this.workspace()
    const rule = workspace?.rules.find(rule => rule.id === workspace.selected)
    if (!workspace || !rule || !this.state.key) return
    const drafts = { ...workspace.drafts }
    if (!operation) delete drafts[rule.id]
    else drafts[rule.id] = {
      revision: drafts[rule.id]?.revision ?? rule.revision,
      generation: ++this.generation, operation,
      conflict: drafts[rule.id]?.conflict,
    }
    this.setWorkspace(this.state.key, { ...workspace, drafts })
  }
  rebase = () => {
    if (this.state.write || this.applying || this.state.stale || this.state.loading) return
    this.invalidate()
    const workspace = this.workspace()
    const rule = workspace?.rules.find(rule => rule.id === workspace.selected)
    const draft = rule && workspace?.drafts[rule.id]
    if (workspace && rule && draft && this.state.key) {
      if (!operationCompatible(draft.operation, rule)) {
        this.set({ message: "The description is missing or already excluded. Your draft is retained but cannot be rebased. Cancel it or choose a different active description." })
        return
      }
      this.setWorkspace(this.state.key, { ...workspace, drafts: {
        ...workspace.drafts, [rule.id]: { ...draft, revision: rule.revision, conflict: false, generation: ++this.generation },
      } })
      this.set({ message: "Draft retained against the loaded revision. Review the change again before applying." })
    }
  }
  load = async () => {
    if (this.state.write?.status === "pending" || this.applying) return
    this.invalidate()
    const id = ++this.loadId
    const source = this.state.source
    this.set({ loading: true, message: "" })
    const info = await this.request(() => this.api.categorizationInfo())
    if (id !== this.loadId) return
    if (info.status !== "ok") {
      this.set({ loading: false, stale: true, message: "Cannot load rule setup. Reload rules when the local workflow is available." })
      return
    }
    const fingerprint = source === "samples" ? info.value.sources.samples.source_hash ?? undefined : undefined
    if (source === "samples" && !fingerprint) {
      this.set({ key: null, loading: false, stale: true, message: "Prepared samples are not configured. Choose Ledger or configure a local sample source, then reload rules." })
      return
    }
    const result = await this.request(() => this.api.categorizationRules(source, fingerprint))
    if (id !== this.loadId) return
    if (result.status !== "ok") {
      this.set({ loading: false, stale: true, message: "Cannot load rules. Any previously loaded rules are stale. Reload rules to recover." })
      return
    }
    // Do not mount a list fetched across a source-file replacement.
    const fingerprintVerified = await this.checkFingerprint(source, fingerprint)
    if (id !== this.loadId) return
    if (!fingerprintVerified) {
      this.sourceUnavailable()
      this.set({ loading: false })
      return
    }
    if (id !== this.loadId) return
    const key = workspaceKey(source, fingerprint)
    const rules = result.value.rules.filter(rule => rule.source === source && (source !== "samples" || rule.source_hash === fingerprint))
    const previous = this.state.workspaces[key]
    const drafts = { ...previous?.drafts }
    for (const rule of rules) {
      const draft = drafts[rule.id]
      if (draft && draft.revision !== rule.revision) drafts[rule.id] = { ...draft, conflict: true, preview: undefined }
    }
    this.setWorkspace(key, {
      rules, drafts, search: previous?.search ?? "",
      selected: rules.some(rule => rule.id === previous?.selected) ? previous!.selected : rules[0]?.id ?? null,
    })
    this.set({ key, loading: false, stale: false, message: "" })
  }
  private async checkFingerprint(source: Source, fingerprint?: string) {
    if (source !== "samples") return true
    const info = await this.request(() => this.api.categorizationInfo())
    return info.status === "ok" && info.value.sources.samples.source_hash === fingerprint
  }
  private capture() {
    const workspace = this.workspace()
    const rule = workspace?.rules.find(rule => rule.id === workspace.selected)
    const draft = rule && workspace?.drafts[rule.id]
    const key = this.state.key
    if (!key || !rule || !draft || this.state.stale || this.state.loading || draft.conflict || draft.revision !== rule.revision || !operationCompatible(draft.operation, rule)) return null
    return { key, rule, draft, source: this.state.source, fingerprint: this.state.source === "samples" ? key.slice(8) : undefined }
  }
  review = async () => {
    if (this.state.write || this.applying) return
    this.invalidate()
    const captured = this.capture()
    if (!captured) return
    const epoch = this.epoch
    this.set({ previewing: true, message: "" })
    const fingerprintVerified = await this.checkFingerprint(captured.source, captured.fingerprint)
    if (epoch !== this.epoch) return
    if (!fingerprintVerified) {
      this.sourceUnavailable()
      return
    }
    const result = await this.request(() => this.api.previewRuleChange({
      source: captured.source, rule_id: captured.rule.id,
      revision: captured.draft.revision, ...captured.draft.operation,
    }, captured.fingerprint))
    if (epoch !== this.epoch) return
    this.set({ previewing: false })
    if (result.status === "ok" && result.value.rule_id === captured.rule.id &&
        result.value.changed === false && result.value.preview_token.trim().length > 0) {
      const workspace = this.state.workspaces[captured.key]
      const draft = workspace?.drafts[captured.rule.id]
      if (draft?.generation !== captured.draft.generation) return
      this.setWorkspace(captured.key, { ...workspace, drafts: {
        ...workspace.drafts, [captured.rule.id]: { ...draft, preview: result.value },
      } })
    } else {
      this.failDraft(captured.key, captured.rule.id, result.status === "conflict")
      if (result.status === "conflict") this.set({ stale: true })
      this.set({ message: result.status === "conflict"
        ? "Saved rule changed. Your draft is retained. Reload rules, compare the saved values and explicitly review your draft against the current revision."
        : "Could not preview this change. No rule update was requested. Review again when the local service is available." })
    }
  }
  private failDraft(key: string, id: number, conflict: boolean) {
    const workspace = this.state.workspaces[key]
    const draft = workspace?.drafts[id]
    if (draft) this.setWorkspace(key, { ...workspace, drafts: {
      ...workspace.drafts, [id]: { ...draft, preview: undefined, conflict },
    } })
  }
  apply = async () => {
    if (this.applying || this.state.write) return
    const captured = this.capture()
    if (!captured?.draft.preview || this.state.previewing) return
    if (!acquireLedgerWrite("category-rule-correction")) return
    const epoch = this.epoch
    this.applying = true
    this.set({ write: { ...captured, status: "pending" }, message: "", recoveryMessage: "" })
    const fingerprintVerified = await this.checkFingerprint(captured.source, captured.fingerprint)
    if (!fingerprintVerified || epoch !== this.epoch) {
      this.applying = false
      releaseLedgerWrite("category-rule-correction")
      this.set({ write: null })
      if (epoch === this.epoch) this.sourceUnavailable()
      return
    }
    const token = captured.draft.preview.preview_token
    let submitted: ReturnType<RulesApi["applyRuleChange"]>
    try {
      submitted = this.api.applyRuleChange({
        source: captured.source, rule_id: captured.rule.id, revision: captured.draft.revision,
        ...captured.draft.operation, preview_token: token,
      }, captured.fingerprint)
    } catch {
      // The non-async API client validates before invoking transport.
      this.applying = false
      releaseLedgerWrite("category-rule-correction")
      this.invalidate()
      this.failDraft(captured.key, captured.rule.id, true)
      this.set({ write: null, stale: true, message: "The change could not be prepared; no update request was submitted. Your draft is retained. Reload and review it again." })
      return
    }
    const result = await this.request(() => submitted)
    this.applying = false
    this.invalidate()
    if (result.status === "ok" && result.value.rule_id === captured.rule.id &&
        result.value.changed === true && result.value.preview_token === token) {
      const workspace = this.state.workspaces[captured.key]
      const drafts = { ...workspace.drafts }
      delete drafts[captured.rule.id]
      this.setWorkspace(captured.key, { ...workspace, drafts })
      releaseLedgerWrite("category-rule-correction")
      this.set({ write: null })
      const source = this.state.source
      const loadId = this.loadId + 1
      await this.load()
      if (this.state.source === source && this.loadId === loadId) {
        this.set({ message: `Change saved. ${result.value.affected_pending} pending records affected; ${result.value.affected_automatic} automatically derived records affected; ${result.value.protected_manual} manual decisions protected.` })
      }
    } else if (result.status === "conflict" || result.status === "rejected") {
      releaseLedgerWrite("category-rule-correction")
      this.set({ write: null, stale: true })
      this.failDraft(captured.key, captured.rule.id, true)
      this.set({ message: "The change was not accepted. Your draft is retained. Reload rules, compare saved values, and review against the current revision before applying." })
    } else {
      this.set({ write: { ...captured, status: "uncertain" }, message: "Cannot verify the write outcome. Do not retry. Reload saved state to check the current rule; the submitted operation remains locked." })
    }
  }
  recover = async () => {
    const write = this.state.write
    if (!write || write.status !== "uncertain" || this.state.recovering) return
    const source = this.state.source
    const key = this.state.key
    const loadId = this.loadId
    this.set({ recovering: true, recoveryMessage: "Checking saved state for the locked operation…" })
    if (!await this.checkFingerprint(write.source, write.fingerprint)) {
      this.set({ recovering: false, recoveryMessage: "The submitted sample source changed or cannot be verified. The operation remains locked. Reload saved state after checking the original source; it will not be replayed." })
      return
    }
    const result = await this.request(() => this.api.categorizationRules(write.source, write.fingerprint))
    if (this.state.write !== write) return
    const fingerprintVerified = await this.checkFingerprint(write.source, write.fingerprint)
    const rule = result.status === "ok" ? result.value.rules.find(rule =>
      rule.id === write.rule.id && rule.source === write.source &&
      (write.source !== "samples" || rule.source_hash === write.fingerprint)) : undefined
    this.set({ recovering: false })
    if (fingerprintVerified && rule && desiredStateMatches(rule, write)) {
      const workspace = this.state.workspaces[write.key]
      const drafts = { ...workspace.drafts }
      delete drafts[write.rule.id]
      this.setWorkspace(write.key, { ...workspace, drafts })
      const verifiedMessage = "Saved state now matches the requested change at a newer revision. This does not prove the original request applied. Impact counts are unavailable."
      releaseLedgerWrite("category-rule-correction")
      this.set({ write: null, recoveryMessage: verifiedMessage })
      // Recovery belongs to the captured operation, not a new source/list load.
      // A later explicit reload can refresh the current list without stale writes.
      if (this.state.source === source && this.state.key === key && this.loadId === loadId) {
        this.set({ message: verifiedMessage, recoveryMessage: "" })
        if (key === write.key) {
          const currentWorkspace = this.state.workspaces[write.key]
          this.setWorkspace(write.key, { ...currentWorkspace, rules: currentWorkspace.rules.map(saved => saved.id === rule.id ? rule : saved) })
        }
      }
    } else {
      this.set({ recoveryMessage: "Cannot verify the requested change in a newer saved revision. The operation remains locked and will not be replayed. Check the local service and reload saved state again; do not resubmit blindly." })
    }
  }
}
