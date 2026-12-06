import { createApiClient } from "@/lib/api/client"
import type { TransactionTypeRuleKind, TransactionTypeRule, TypeRulePreview } from "@/lib/api/categorization"
import { acquireLedgerWrite, ledgerWriteBusy, releaseLedgerWrite } from "../../lib/state/ledger-write-lock.ts"

type Draft = { action: "update_type" | "disable"; kind?: TransactionTypeRuleKind; preview?: TypeRulePreview }
type Write = { rule: TransactionTypeRule; draft: Draft; status: "pending" | "uncertain" }
type State = { rules: TransactionTypeRule[]; loading: boolean; error: string; message: string; selected: number | null; drafts: Record<number, Draft>; write: Write | null }
type Api = ReturnType<typeof createApiClient>

/** Ledger-only saved type rules. Kept in memory across Rules route changes. */
export class TypeRulesStore {
  private state: State = { rules: [], loading: false, error: "", message: "", selected: null, drafts: {}, write: null }
  private listeners = new Set<() => void>()
  private loadId = 0
  private generation = 0
  private api: Api
  constructor(api: Api = createApiClient()) { this.api = api }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  private patch(next: Partial<State>) { this.state = { ...this.state, ...next }; this.listeners.forEach(listener => listener()) }

  load = async () => {
    if (this.state.write?.status === "pending") return
    const id = ++this.loadId
    this.patch({ loading: true, error: "" })
    const result = await this.api.transactionTypeRules()
    if (id !== this.loadId) return
    if (result.status !== "ok") { this.patch({ loading: false, error: result.status === "aborted" ? "Type rules took too long to load. Retry." : result.message }); return }
    const rules = result.value
    const drafts = { ...this.state.drafts }
    for (const rule of rules) {
      const draft = drafts[rule.id]
      if (draft && this.state.rules.find(item => item.id === rule.id)?.revision !== rule.revision)
        drafts[rule.id] = { ...draft, preview: undefined }
    }
    this.patch({ rules, drafts, selected: rules.some(rule => rule.id === this.state.selected) ? this.state.selected : rules[0]?.id ?? null, loading: false })
  }
  select = (id: number) => { if (!this.state.write) this.patch({ selected: id }) }
  edit = (draft: Draft | null) => {
    if (this.state.write || ledgerWriteBusy() || this.state.selected === null) return
    const drafts = { ...this.state.drafts }
    if (!draft) delete drafts[this.state.selected]
    else drafts[this.state.selected] = draft
    this.patch({ drafts })
  }
  preview = async () => {
    const id = this.state.selected
    if (id === null) return
    const rule = this.state.rules.find(item => item.id === id), draft = this.state.drafts[id]
    if (!rule || !draft || this.state.write) return
    const generation = ++this.generation
    const result = await this.api.previewTransactionTypeRule({ rule_id: rule.id, revision: rule.revision, action: draft.action, ...(draft.kind ? { kind: draft.kind } : {}) })
    if (generation !== this.generation || this.state.selected !== id || this.state.drafts[id] !== draft) return
    if (result.status === "ok" && "preview_token" in result.value && result.value.rule_id === rule.id &&
        result.value.revision === rule.revision && result.value.action === draft.action &&
        (draft.action !== "update_type" || result.value.kind === draft.kind))
      this.edit({ ...draft, preview: result.value })
    else this.patch({ error: result.status === "conflict" ? "Type rule changed. Reload and review the saved rule before previewing again." : "Could not preview the type rule change. No change was submitted." })
  }
  apply = async () => {
    const id = this.state.selected, rule = this.state.rules.find(item => item.id === id), draft = id === null ? undefined : this.state.drafts[id]
    if (!rule || !draft?.preview || this.state.write) return
    if (!acquireLedgerWrite("type-rule-correction")) return
    const submitted = { ...draft }, preview = submitted.preview
    this.patch({ write: { rule, draft: submitted, status: "pending" }, error: "" })
    if (!preview) return
    const result = await this.api.updateTransactionTypeRule({ rule_id: rule.id, revision: rule.revision, action: draft.action, ...(draft.kind ? { kind: draft.kind } : {}), preview_token: preview.preview_token })
    if (result.status === "ok" && "active" in result.value && result.value.rule_id === rule.id && result.value.revision === rule.revision + 1 && result.value.action === draft.action &&
        (draft.action === "disable" ? result.value.active === 0 : result.value.kind === draft.kind)) {
      const drafts = { ...this.state.drafts }; delete drafts[rule.id]
      releaseLedgerWrite("type-rule-correction")
      this.patch({ write: null, drafts, message: "" })
      if (typeof window !== "undefined") window.dispatchEvent(new Event("ledger-transactions-updated"))
      await this.load()
      this.patch({ message: "Type rule change saved." })
    } else if (result.status === "conflict" || result.status === "rejected") {
      releaseLedgerWrite("type-rule-correction")
      this.patch({ write: null, error: result.message ?? "Type rule changed. Reload and review it before continuing." })
    } else this.patch({ write: { rule, draft: submitted, status: "uncertain" }, error: "Type rule outcome is unknown. Reload saved type rules to verify the newer revision. The change will not be retried." })
  }
  recover = async () => {
    const write = this.state.write
    if (!write || write.status !== "uncertain") return
    const result = await this.api.transactionTypeRules()
    if (this.state.write !== write) return
    const saved = result.status === "ok" ? result.value.find(item => item.id === write.rule.id) : undefined
    const matches = saved && saved.revision === write.rule.revision + 1 &&
      saved.description === write.rule.description &&
      saved.account_scope === write.rule.account_scope &&
      saved.institution_scope === write.rule.institution_scope &&
      saved.source_type_scope === write.rule.source_type_scope &&
      saved.country_scope === write.rule.country_scope &&
      saved.direction_scope === write.rule.direction_scope &&
      saved.match_scope === write.rule.match_scope &&
      (write.draft.action === "disable"
        ? saved.active === 0 && saved.kind === write.rule.kind
        : saved.active === 1 && saved.kind === write.draft.kind)
    if (matches) {
      const drafts = { ...this.state.drafts }; delete drafts[write.rule.id]
      releaseLedgerWrite("type-rule-correction")
      this.patch({ rules: result.status === "ok" ? result.value : this.state.rules, drafts, write: null, error: "", message: "Current saved type rule matches the requested change at a newer revision. The original request was not replayed." })
      if (typeof window !== "undefined") window.dispatchEvent(new Event("ledger-transactions-updated"))
    } else this.patch({ error: "Cannot verify the requested type rule change. It remains locked and will not be replayed." })
  }
}

export const typeRulesStore = new TypeRulesStore()
