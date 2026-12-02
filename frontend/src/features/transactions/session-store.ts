import { createApiClient } from "@/lib/api/client"
import type { ReviewFields, Transaction } from "@/lib/api/ledger"
import { validateReviewFields } from "@/lib/api/ledger"
import { ledgerWriteBusy } from "@/lib/state/ledger-write-lock"
import {
  emptyFilters, emptyKnowledge, reviewValues, transactionIntentValues, sameReview, transactionKey,
  type Filters, type KnowledgeForm,
} from "./model"

type Merchant = { source: "user"; id: string; name: string; country: string }
type Draft = {
  values: ReviewFields; expected: ReviewFields; expectedType: ReviewFields["kind"]
  version: number; generation: number
}
type Write = {
  status: "pending" | "uncertain" | "conflict"
  values: ReviewFields; expected: ReviewFields; generation: number
  expectedType: ReviewFields["kind"]; expectedVersion: number
}
type KnowledgeWrite = {
  id: number; status: "pending" | "uncertain"; stage: "merchant" | "rule"
  name: string; country: string; payload?: Record<string, unknown>
}
type State = {
  rows: Transaction[]; loaded: boolean; loading: boolean; error: string
  drafts: Record<string, Draft>; writes: Record<string, Write>
  comparisons: Record<string, Transaction>; messages: Record<string, string>
  forms: Record<string, KnowledgeForm>; merchants: Merchant[]; merchantError: string
  knowledgeWrite: KnowledgeWrite | null; knowledgeMessages: Record<string, string>
  knowledgeCandidates: Merchant[]
  knowledgeReconciling: boolean
  selected: number | null; filters: Filters; additional: boolean
  reloading: Record<string, boolean>
}

/** Session-only state: no persistent financial browser cache or mutation replay. */
export class TransactionsSessionStore {
  private state: State = {
    rows: [], loaded: false, loading: false, error: "", drafts: {}, writes: {},
    comparisons: {}, messages: {}, forms: {}, merchants: [], merchantError: "",
    knowledgeWrite: null, knowledgeMessages: {}, knowledgeCandidates: [], knowledgeReconciling: false, selected: null,
    filters: { ...emptyFilters }, additional: false, reloading: {},
  }
  private listeners = new Set<() => void>()
  private readGeneration = 0
  private merchantReadGeneration = 0
  private reloadGeneration = new Map<number, number>()
  private api: ReturnType<typeof createApiClient>
  constructor(api = createApiClient()) { this.api = api }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private patch(update: Partial<State>) {
    this.state = { ...this.state, ...update }
    this.listeners.forEach((listener) => listener())
  }
  private message(id: number, message: string) {
    this.patch({ messages: { ...this.state.messages, [transactionKey(id)]: message } })
  }
  private knowledgeMessage(id: number, message: string) {
    this.patch({ knowledgeMessages: { ...this.state.knowledgeMessages, [transactionKey(id)]: message } })
  }
  setFilters = (filters: Filters) => this.patch({ filters })
  setAdditional = (additional: boolean) => this.patch({ additional })
  select = (selected: number) => this.patch({ selected })
  values(row: Transaction) { return this.state.drafts[transactionKey(row.id)]?.values ?? transactionIntentValues(row) }
  form(row: Transaction) {
    return this.state.forms[transactionKey(row.id)] ?? {
      ...emptyKnowledge,
      merchantId: row.merchant_source === "user" ? row.merchant_id ?? "" : "",
    }
  }
  edit = (row: Transaction, values: ReviewFields) => {
    const key = transactionKey(row.id), previous = this.state.drafts[key]
    if ((values.kind === "transfer" || values.kind === "paypal_transfer") &&
        (row.transaction_type ?? row.kind) !== values.kind &&
        values.category === row.category && row.category === "Uncategorized") values = { ...values, category: "Other" }
    this.patch({ drafts: { ...this.state.drafts, [key]: {
      values, expected: previous?.expected ?? reviewValues(row),
      expectedType: previous?.expectedType ?? row.transaction_type ?? row.kind,
      version: previous?.version ?? row.review_version ?? 0,
      generation: (previous?.generation ?? 0) + 1,
    } } })
  }
  editKnowledge = (row: Transaction, form: KnowledgeForm) => {
    if (this.state.knowledgeWrite || Object.keys(this.state.writes).length) return
    this.patch({ forms: { ...this.state.forms, [transactionKey(row.id)]: form } })
  }
  refresh = async () => {
    const generation = ++this.readGeneration
    this.patch({ loading: true, error: "" })
    const result = await this.api.transactions()
    if (generation !== this.readGeneration) return
    if (result.status === "ok") this.patch({ rows: result.value, loaded: true, loading: false })
    else this.patch({ loading: false, error: result.status === "aborted" ? "Loading timed out. Retry to load saved transactions." : "message" in result ? result.message : "Could not load transactions." })
  }
  loadMerchants = async () => {
    const generation = ++this.merchantReadGeneration
    const result = await this.api.userMerchants()
    if (generation !== this.merchantReadGeneration) return
    if (result.status === "ok") this.patch({ merchants: result.value, merchantError: "" })
    else this.patch({ merchantError: "Saved merchants could not be loaded. Retry before selecting an identity." })
  }
  private acknowledge(id: number, write: Write, review: ReviewFields, message: string, metadata: Partial<Transaction> = {}) {
    const key = transactionKey(id), drafts = { ...this.state.drafts }, writes = { ...this.state.writes }
    const current = drafts[key]
    const newerEdits = !!current && current.generation !== write.generation
    if (current?.generation === write.generation) delete drafts[key]
    else if (current) drafts[key] = {
      ...current, expected: review,
      expectedType: metadata.transaction_type ?? review.kind,
      version: metadata.review_version ?? write.expectedVersion + 1,
    }
    delete writes[key]
    this.readGeneration++
    this.patch({
      drafts, writes, loading: false,
      rows: this.state.rows.map((row) => row.id === id ? { ...row, ...review, ...metadata } : row),
    })
    void this.refresh()
    this.message(id, newerEdits
      ? `${message} Newer unsaved edits retained. The editor shows your later choices, not the saved values; inspect and save them separately.`
      : message)
  }
  save = async (row: Transaction) => {
    const key = transactionKey(row.id)
    if (this.state.writes[key] || this.state.reloading[key] || this.state.knowledgeWrite) return
    if (ledgerWriteBusy()) { this.message(row.id, "Another ledger decision is pending or unresolved. Recover it before saving this transaction."); return }
    const draft = this.state.drafts[key]
    const write: Write = {
      status: "pending", values: { ...this.values(row) },
      expected: { ...(draft?.expected ?? reviewValues(row)) }, generation: draft?.generation ?? 0,
      expectedType: draft?.expectedType ?? row.transaction_type ?? row.kind,
      expectedVersion: draft?.version ?? row.review_version ?? 0,
    }
    try { validateReviewFields(write.values); validateReviewFields(write.expected) }
    catch { this.message(row.id, "Enter a category and a group of at most 100 characters."); return }
    this.readGeneration++
    const comparisons = { ...this.state.comparisons }
    delete comparisons[key]
    this.patch({ loading: false, comparisons, writes: { ...this.state.writes, [key]: write } })
    this.message(row.id, "Saving transaction…")
    try {
      const result = await this.api.updateTransaction(row.id, write.values, write.expected, write.expectedVersion)
      const savedType = result.status === "ok" ? result.value.transaction_type ?? result.value.review.kind : undefined
      if (result.status === "ok" && result.value.updated === row.id &&
          savedType === write.values.kind &&
          result.value.review.category === write.values.category &&
          result.value.review.irregular === write.values.irregular &&
          result.value.review.group_name === write.values.group_name) {
         this.acknowledge(row.id, write, result.value.review, "Transaction saved. Ordinary Save does not learn a rule.", {
          transaction_type: savedType,
          transfer_status: result.value.transfer_status,
          paired_transaction_id: result.value.paired_transaction_id,
           review_version: result.value.review_version,
         })
         if (typeof window !== "undefined")
           window.dispatchEvent(new Event("ledger-transactions-updated"))
      } else if (result.status === "conflict") {
        this.patch({ writes: { ...this.state.writes, [key]: { ...write, status: "conflict" } } })
        this.message(row.id, "Saved values changed in another tab. Your draft is retained. Reload saved values to compare and explicitly rebase.")
      } else if (result.status === "rejected") {
        const writes = { ...this.state.writes }; delete writes[key]
        this.patch({ writes }); this.message(row.id, result.message)
      } else this.uncertain(row.id, write)
    } catch { this.uncertain(row.id, write) }
  }
  private uncertain(id: number, write: Write) {
    this.patch({ writes: { ...this.state.writes, [transactionKey(id)]: { ...write, status: "uncertain" } } })
    this.message(id, "Write outcome uncertain. Do not retry. Reload saved state to compare current saved review values.")
  }
  reloadSaved = async (id: number) => {
    const key = transactionKey(id)
    if (this.state.reloading[key] || this.state.writes[key]?.status === "pending") return
    const generation = (this.reloadGeneration.get(id) ?? 0) + 1
    this.reloadGeneration.set(id, generation)
    this.patch({ reloading: { ...this.state.reloading, [key]: true } })
    const result = await this.api.transactions()
    if (this.reloadGeneration.get(id) !== generation) return
    this.patch({ reloading: { ...this.state.reloading, [key]: false } })
    if (result.status !== "ok") {
      this.message(id, "Could not reload saved state. Your draft and any write lock are retained."); return
    }
    const saved = result.value.find((row) => row.id === id)
    if (!saved) { this.message(id, "Transaction missing from saved state. Draft and write lock retained."); return }
    const write = this.state.writes[key]
    this.readGeneration++
    this.patch({
      loading: false,
      rows: result.value,
      comparisons: { ...this.state.comparisons, [key]: saved },
    })
    const savedIntent = transactionIntentValues(saved)
    const verifiedRevision = !!write && (saved.review_version ?? 0) === write.expectedVersion + 1
    if (write?.status === "uncertain" && verifiedRevision &&
        sameReview(savedIntent, write.values) &&
        !(savedIntent.kind === write.expectedType && savedIntent.category === write.expected.category &&
          savedIntent.irregular === write.expected.irregular && savedIntent.group_name === write.expected.group_name)) {
      this.acknowledge(id, write, reviewValues(saved),
        "Current saved review values equal the submitted fields at a newer revision. This does not establish which request saved it.",
        { transaction_type: saved.transaction_type, transfer_status: saved.transfer_status,
          paired_transaction_id: saved.paired_transaction_id, review_version: saved.review_version })
    } else if (write?.status === "uncertain") {
      this.message(id, "Current saved values do not establish the submitted change (including unchanged values). Write remains locked; do not replay.")
    } else this.message(id, "Saved values loaded for comparison. Your draft has not been replaced. Choose whether to keep it and rebase.")
  }
  rebase = (id: number, keepDraft: boolean) => {
    const key = transactionKey(id), saved = this.state.comparisons[key], write = this.state.writes[key]
    if (!saved || this.state.knowledgeWrite || this.state.reloading[key] || (write && write.status !== "conflict")) return
    const drafts = { ...this.state.drafts }, writes = { ...this.state.writes }
    if (keepDraft && drafts[key]) drafts[key] = {
      ...drafts[key],
      expected: reviewValues(saved),
      expectedType: saved.transaction_type ?? saved.kind,
      version: saved.review_version ?? 0,
    }
    else delete drafts[key]
    delete writes[key]
    this.patch({ drafts, writes })
    this.message(id, keepDraft ? "Draft retained and rebased on the loaded saved values. Inspect before saving." : "Draft replaced with loaded saved values.")
  }
  createMerchant = async (row: Transaction) => {
    if (this.state.knowledgeWrite || Object.keys(this.state.writes).length) return
    const form = this.form(row), name = form.name.trim()
    if (!name || name.length > 200) { this.knowledgeMessage(row.id, "Enter a merchant name of at most 200 characters."); return }
    const operation: KnowledgeWrite = { id: row.id, status: "pending", stage: "merchant", name, country: form.country }
    this.patch({ knowledgeWrite: operation, knowledgeCandidates: [] })
    this.knowledgeMessage(row.id, "Creating merchant identity only…")
    try {
      const result = await this.api.createMerchant(name, form.country)
      if (result.status === "ok" && result.value.name === name && result.value.country === form.country) {
        this.merchantReadGeneration++
        this.patch({
          knowledgeWrite: null,
          merchants: [...this.state.merchants.filter((item) => item.id !== result.value.id), result.value],
          forms: { ...this.state.forms, [transactionKey(row.id)]: { ...form, merchantId: result.value.id } },
        })
        this.knowledgeMessage(row.id, "Merchant created and selected. No category or reusable rule was saved.")
      } else this.finishKnowledgeFailure(operation, result)
    } catch { this.finishKnowledgeFailure(operation) }
  }
  saveKnowledge = async (row: Transaction) => {
    if (this.state.knowledgeWrite || Object.keys(this.state.writes).length) return
    const form = this.form(row), values = this.values(row)
    if (values.kind !== "expense") return
    if (form.remember && !form.merchantId) {
      this.knowledgeMessage(row.id, "Select or create a merchant before remembering for that merchant."); return
    }
    const category = form.includeCategory && !form.alwaysReview && values.category !== "Uncategorized" ? values.category.trim() : ""
    if (!form.alwaysReview && !category && !form.merchantId) {
      this.knowledgeMessage(row.id, "Choose a merchant identity, explicitly include a category, or choose Always review."); return
    }
    const payload = {
      scope: form.remember ? "merchant" : "exact_description", value: row.description,
      category, ...(form.merchantId ? { merchant: { source: "user", id: form.merchantId } } : {}),
      account: form.allAccounts ? "" : row.account, institution: form.institution.trim(),
      always_review: form.alwaysReview, remember_for_merchant: form.remember,
    }
    const operation: KnowledgeWrite = { id: row.id, stage: "rule", status: "pending", name: "", country: "", payload }
    this.patch({ knowledgeWrite: operation })
    this.knowledgeMessage(row.id, "Saving explicit reusable knowledge…")
    try {
      const result = await this.api.saveMerchantRule(payload)
      if (result.status === "ok" && result.value.scope === payload.scope &&
          result.value.category === category && result.value.always_review === form.alwaysReview) {
        this.patch({ knowledgeWrite: null })
        this.knowledgeMessage(row.id, "Reusable rule saved. This separate action does not save transaction review fields or change historical transactions.")
      } else this.finishKnowledgeFailure(operation, result)
    } catch { this.finishKnowledgeFailure(operation) }
  }
  private finishKnowledgeFailure(operation: KnowledgeWrite, result?: { status: string; message?: string }) {
    if (result?.status === "rejected" || result?.status === "conflict") {
      this.patch({ knowledgeWrite: null })
      this.knowledgeMessage(operation.id, result.message ?? "Knowledge save rejected. Check the values.")
    } else {
      this.patch({ knowledgeWrite: { ...operation, status: "uncertain" } })
      this.knowledgeMessage(operation.id, "Knowledge write outcome uncertain. Forms remain frozen across navigation. Do not create or save it again; use Reload saved state.")
    }
  }
  reconcileKnowledge = async () => {
    const operation = this.state.knowledgeWrite
    if (!operation || operation.status !== "uncertain" || this.state.knowledgeReconciling) return
    // Acquire before awaiting: duplicate clicks cannot start competing recoveries.
    // The operation object pins both transaction identity and captured inputs.
    this.patch({ knowledgeReconciling: true, knowledgeCandidates: [] })
    try {
      if (operation.stage === "merchant") {
        const result = await this.api.userMerchants()
        if (this.state.knowledgeWrite !== operation) return
        const matches = result.status === "ok"
          ? result.value.filter((merchant) => merchant.name === operation.name && merchant.country === operation.country) : []
        if (matches.length > 0) {
          this.merchantReadGeneration++
          this.patch({
            merchants: result.status === "ok" ? result.value : this.state.merchants,
            knowledgeCandidates: matches,
          })
          this.knowledgeMessage(operation.id, "Current merchants matching the requested name and country are available below. Names are not unique and none proves which identity this request created. Explicitly choose an existing identity to use instead; do not create again.")
        } else {
          this.patch({ knowledgeCandidates: [] })
          this.knowledgeMessage(operation.id, "Could not identify the desired current merchant. Write remains unresolved and locked; do not replay.")
        }
      } else {
        const payload = operation.payload!
        const result = await this.api.resolveMerchantRule(String(payload.value), String(payload.account), String(payload.institution))
        if (this.state.knowledgeWrite !== operation) return
        // Resolution hides exact scope/overlapping rules and cannot prove the saved rule.
        this.knowledgeMessage(operation.id, result.status === "ok"
          ? `Current resolution: ${result.value ? `${String(result.value.status)} · ${String(result.value.reason)} · category ${String(result.value.category ?? "none")}` : "no rule"}. Existing reads do not prove the exact saved rule and scope. Write remains unresolved and locked; do not replay.`
          : "Could not read current rule resolution. Write remains unresolved and locked; do not replay.")
      }
    } catch {
      if (this.state.knowledgeWrite === operation)
        this.knowledgeMessage(operation.id, "Could not read current saved knowledge. Write remains unresolved and locked; do not replay.")
    } finally {
      this.patch({ knowledgeReconciling: false })
    }
  }
  useExistingMerchant = (merchantId: string) => {
    const operation = this.state.knowledgeWrite
    if (this.state.knowledgeReconciling || operation?.stage !== "merchant" || operation.status !== "uncertain" ||
        !this.state.knowledgeCandidates.some((merchant) => merchant.id === merchantId)) return
    const key = transactionKey(operation.id)
    this.patch({
      knowledgeWrite: null, knowledgeCandidates: [],
      forms: { ...this.state.forms, [key]: { ...(this.state.forms[key] ?? emptyKnowledge), merchantId } },
    })
    this.knowledgeMessage(operation.id, "Explicitly selected an existing current merchant identity instead. The original creation outcome is not proven; it will not be replayed. No category or rule has been saved.")
  }
}
