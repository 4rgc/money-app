import { createApiClient } from "@/lib/api/client"
import type { Transaction, ReviewFields } from "@/lib/api/ledger"
import { acquireLedgerWrite, releaseLedgerWrite } from "@/lib/state/ledger-write-lock"

type Draft = { category: string; expected: ReviewFields; version: number; generation: number }
type Write = { id: number; category: string; expected: ReviewFields; expectedType: ReviewFields["kind"]; version: number; generation: number; status: "pending" | "uncertain" | "conflict" }
type State = {
  rows: Transaction[]; loaded: boolean; loading: boolean; error: string
  drafts: Record<number, Draft>; write: Write | null; message: string; compared?: Transaction
}

type Api = ReturnType<typeof createApiClient>

/** Session-only Transfer queue, separate from category review groups. */
export class TransferStore {
  private state: State = { rows: [], loaded: false, loading: false, error: "", drafts: {}, write: null, message: "" }
  private listeners = new Set<() => void>()
  private generation = 0
  private api: Api
  constructor(api: Api = createApiClient()) { this.api = api }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  private patch(next: Partial<State>) { this.state = { ...this.state, ...next }; this.listeners.forEach(listener => listener()) }

  load = async () => {
    const generation = ++this.generation
    this.patch({ loading: true, error: "" })
    const result = await this.api.transfers()
    if (generation !== this.generation) return
    if (result.status === "ok") this.patch({ rows: result.value, loaded: true, loading: false })
    else this.patch({ loading: false, error: result.status === "aborted" ? "Transfer list loading timed out. Retry to load unmatched Transfers." : result.message })
  }

  edit = (row: Transaction, category: string) => {
    if (this.state.write || row.transfer_status !== "unpaired" || (row.transaction_type ?? row.kind) !== "transfer") return
    const previous = this.state.drafts[row.id]
    this.patch({ drafts: { ...this.state.drafts, [row.id]: {
      category, expected: previous?.expected ?? {
        kind: row.kind, category: row.category, irregular: row.irregular, group_name: row.group_name,
      },
      version: previous?.version ?? row.review_version ?? 0,
      generation: (previous?.generation ?? 0) + 1,
    } }, message: "" })
  }

  save = async (row: Transaction) => {
    if (this.state.write || row.transfer_status !== "unpaired") return
    const draft = this.state.drafts[row.id]
    if (!draft || !draft.category.trim() || draft.category.length > 100) {
      this.patch({ message: "Enter a category of at most 100 characters before saving." }); return
    }
    const key = `transfer:${row.id}`
    if (!acquireLedgerWrite(key)) {
      this.patch({ message: "Another ledger change is pending. Finish or reload it before saving this Transfer." }); return
    }
    const write: Write = {
      id: row.id, category: draft.category, expected: draft.expected,
      expectedType: row.transaction_type ?? row.kind,
      version: draft.version, generation: draft.generation, status: "pending",
    }
    ++this.generation
    this.patch({ write, message: "Saving Transfer category…" })
    try {
      const result = await this.api.updateTransaction(row.id, {
        kind: "transfer", category: write.category, irregular: write.expected.irregular, group_name: write.expected.group_name,
      }, write.expected, write.version)
      if (result.status === "ok" && result.value.updated === row.id &&
          (result.value.transaction_type ?? result.value.review.kind) === "transfer" &&
          (result.value.review_version ?? 0) > write.version &&
          result.value.review.category === write.category &&
          result.value.review.irregular === write.expected.irregular &&
          result.value.review.group_name === write.expected.group_name) {
        this.acknowledge(write, "Transfer category saved. Its Transfer identity is unchanged.")
      } else if (result.status === "conflict" || result.status === "rejected") {
        this.patch({ write: { ...write, status: "conflict" }, message: result.message ?? "Saved Transfer changed. Reload current values before deciding whether to rebase." })
      } else this.patch({ write: { ...write, status: "uncertain" }, message: "Transfer save outcome is unknown. Reload saved state to verify it. The write will not be replayed." })
    } catch {
      this.patch({ write: { ...write, status: "uncertain" }, message: "Transfer save outcome is unknown. Reload saved state to verify it. The write will not be replayed." })
    }
  }

  private acknowledge(write: Write, message: string) {
    const drafts = { ...this.state.drafts }
    if (drafts[write.id]?.generation === write.generation) delete drafts[write.id]
    else if (drafts[write.id]) drafts[write.id] = { ...drafts[write.id], expected: { ...drafts[write.id].expected, category: write.category } }
    this.patch({ write: null, drafts, compared: undefined, message })
    releaseLedgerWrite(`transfer:${write.id}`)
    void this.refreshAll()
  }

  reloadSaved = async () => {
    const write = this.state.write
    if (!write || write.status === "pending") return
    const generation = ++this.generation
    this.patch({ loading: true, error: "" })
    const [result, transfers] = await Promise.all([this.api.transactions(), this.api.transfers()])
    if (this.state.write !== write || generation !== this.generation) return
    this.patch({ loading: false })
    if (result.status !== "ok") {
      this.patch({ message: "Could not reload saved transactions. Your draft and write lock remain." }); return
    }
    const saved = result.value.find(row => row.id === write.id)
    if (!saved) { this.patch({ message: "Transfer is missing from saved state. Draft and write lock remain." }); return }
    if (transfers.status === "ok") this.patch({ rows: transfers.value, compared: saved, loaded: true, error: "" })
    else this.patch({ compared: saved, error: "Current transaction values loaded, but the unmatched Transfers list could not be refreshed." })
    const savedType = saved.transaction_type ?? saved.kind
    const unchanged = savedType === write.expectedType &&
      saved.category === write.expected.category &&
      saved.irregular === write.expected.irregular &&
      saved.group_name === write.expected.group_name
    const matchesSubmitted = (saved.review_version ?? 0) > write.version &&
      savedType === "transfer" && saved.category === write.category &&
      saved.irregular === write.expected.irregular &&
      saved.group_name === write.expected.group_name &&
      !unchanged &&
      ["unpaired", "paired"].includes(saved.transfer_status ?? "")
    if (write.status === "uncertain" && matchesSubmitted) {
      this.acknowledge(write, "Current saved values match the submitted Transfer snapshot at a newer revision. This does not establish which request saved it; the write was not replayed.")
    } else {
      this.patch({ write: { ...write, status: "conflict" }, message: "Current saved values do not verify the requested category. The write remains locked; compare or rebase explicitly." })
    }
  }

  rebase = (row: Transaction, keepDraft: boolean) => {
    const write = this.state.write
    if (!write || write.id !== row.id || write.status !== "conflict") return
    const current = this.state.compared ?? this.state.rows.find(item => item.id === row.id)
    if (!current) return
    if (keepDraft && (current.transfer_status !== "unpaired" || (current.transaction_type ?? current.kind) !== "transfer")) {
      this.patch({ message: "This record is no longer an unmatched Transfer. Keep its saved state and review it in Transactions instead." })
      return
    }
    const drafts = { ...this.state.drafts }
    if (keepDraft && drafts[row.id]) drafts[row.id] = {
      ...drafts[row.id],
      expected: { kind: current.kind, category: current.category, irregular: current.irregular, group_name: current.group_name },
      version: current.review_version ?? 0,
    }
    else delete drafts[row.id]
    this.patch({ write: null, drafts, compared: undefined, message: keepDraft ? "Category draft retained against the loaded version. Review it before saving." : "Loaded saved category restored." })
    releaseLedgerWrite(`transfer:${row.id}`)
  }

  private async refreshAll() {
    const generation = ++this.generation
    const [transactions, transfers] = await Promise.all([this.api.transactions(), this.api.transfers()])
    if (generation !== this.generation) return
    if (transactions.status === "ok" && typeof window !== "undefined")
      window.dispatchEvent(new Event("ledger-transactions-updated"))
    if (transfers.status === "ok") this.patch({ rows: transfers.value, loaded: true, error: "" })
    else if (transfers.status !== "aborted") this.patch({ error: "The category was saved, but the Transfers queue could not refresh. Retry loading it." })
  }
}

export const transferStore = new TransferStore()
