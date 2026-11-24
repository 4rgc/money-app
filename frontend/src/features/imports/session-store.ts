import { createApiClient } from "../../lib/api/client.ts"
import { initialSetup, readImportFile, verifyLedger, type FrozenOperation, type Mapping, type Preview, type Setup } from "./model.ts"
import type { Account } from "../../lib/api/accounts.ts"

type Client = Pick<ReturnType<typeof createApiClient>, "previewImport" | "commitImport" | "transactions" | "accounts" | "createAccount" | "accountCreation">
type Creation = { name: string; operation_id: string; choice: number; phase: "pending" | "uncertain" | "checking" | "absent" }
export type ImportsState = {
  setup: Setup; step: number; preview: Preview | null; selected: number[]
  busy: "file" | "preview" | "commit" | "recovery" | null
  error: string; notice: string; operation: FrozenOperation | null
  accounts: Account[]; accountList: "idle" | "loading" | "ready" | "error"
  accountError: string; accountNotice: string; newAccount: boolean; accountName: string
  creation: Creation | null; existingAccount: Account | null
}

export class ImportsSessionStore {
  private state: ImportsState = {
    setup: structuredClone(initialSetup), step: 0, preview: null, selected: [],
    busy: null, error: "", notice: "", operation: null,
    accounts: [], accountList: "idle", accountError: "", accountNotice: "",
    newAccount: false, accountName: "", creation: null, existingAccount: null,
  }
  private generation = 0
  private fileGeneration = 0
  private readingFile = false
  private locked = false
  private choice = 0
  private listGeneration = 0
  private accountsRevision = 0
  private listeners = new Set<() => void>()
  private api: Client
  constructor(api: Client = createApiClient()) { this.api = api }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private update(patch: Partial<ImportsState>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach(listener => listener())
  }
  private invalidate(setup: Setup) {
    ++this.generation
    this.update({ setup, preview: null, selected: [], error: "", notice: "",
      busy: this.readingFile ? "file" : null })
  }
  setAccount(accountId: number | null) {
    if (this.locked) return
    const account = this.state.accounts.find(account => account.id === accountId)
    if (accountId !== null && !account) return
    ++this.choice
    this.invalidate({ ...this.state.setup, account: account?.name ?? "", accountId: account?.id ?? null })
  }
  async loadAccounts() {
    const generation = ++this.listGeneration
    const revision = this.accountsRevision
    this.update({ accountList: "loading" })
    try {
      const result = await this.api.accounts()
      if (generation !== this.listGeneration) return
      if (result.status !== "ok") { this.update({ accountList: "error" }); return }
      const accounts = revision === this.accountsRevision ? result.value :
        [...result.value, ...this.state.accounts.filter(account => !result.value.some(item => item.id === account.id))]
      this.update({ accounts, accountList: "ready" })
    } catch {
      if (generation === this.listGeneration) this.update({ accountList: "error" })
    }
  }
  showNewAccount() { if (!this.locked) this.update({ newAccount: true }) }
  setAccountName(accountName: string) {
    if (!this.state.creation && !this.locked) this.update({ accountName, accountError: "", existingAccount: null })
  }
  selectExistingAccount() {
    const account = this.state.existingAccount
    if (account && !this.locked) {
      this.setAccount(account.id)
      this.update({ existingAccount: null, newAccount: false, accountName: "", accountNotice: "Existing account selected." })
    }
  }
  private rememberAccount(account: Account) {
    ++this.accountsRevision
    this.update({ accounts: [...this.state.accounts.filter(item => item.id !== account.id), account] })
  }
  private acknowledgeAccount(account: Account, creation: Creation) {
    this.rememberAccount(account)
    const select = creation.choice === this.choice && !this.locked
    if (select) this.setAccount(account.id)
    this.update({ creation: null, newAccount: false, accountName: "", accountError: "",
      accountNotice: `Account ${account.name} saved.${select ? " Selected for import." : " Your current destination is unchanged."}` })
  }
  async createAccount() {
    if (this.locked || this.state.creation) return
    const name = this.state.accountName.trim()
    if (!name || name.length > 100) {
      this.update({ accountError: "Enter an account name of at most 100 characters." }); return
    }
    const operation_id = crypto.randomUUID().replaceAll("-", "")
    const creation: Creation = { name, operation_id, choice: this.choice, phase: "pending" }
    this.update({ creation, accountName: name, accountError: "", accountNotice: "", existingAccount: null })
    await this.submitAccount(creation)
  }
  private async submitAccount(creation: Creation) {
    try {
      const result = await this.api.createAccount(creation.name, creation.operation_id)
      if (result.status === "ok") {
        if (result.value.account.name !== creation.name ||
            (result.value.status === "created" && result.value.operation_id !== creation.operation_id)) throw new Error()
        if (result.value.status === "created") this.acknowledgeAccount(result.value.account, creation)
        else {
          this.rememberAccount(result.value.account)
          this.update({ creation: null, existingAccount: result.value.account,
            accountNotice: "An account with this exact name already exists. Select it explicitly to use it." })
        }
      } else if (result.status === "rejected" || result.status === "conflict") {
        this.update({ creation: null, accountError: "Account creation was rejected. Check the name and try again." })
      } else throw new Error()
    } catch {
      this.update({ creation: { ...creation, phase: "uncertain" },
        accountError: "Account creation outcome is uncertain. Check the exact saved operation before retrying." })
    }
  }
  async recoverAccountCreation() {
    const creation = this.state.creation
    if (!creation || creation.phase !== "uncertain") return
    this.update({ creation: { ...creation, phase: "checking" }, accountError: "" })
    try {
      const result = await this.api.accountCreation(creation.operation_id)
      if (result.status !== "ok" || result.value.operation_id !== creation.operation_id ||
          (result.value.account && result.value.account.name !== creation.name)) throw new Error()
      if (result.value.account) this.acknowledgeAccount(result.value.account, creation)
      else this.update({ creation: { ...creation, phase: "absent" },
        accountNotice: "No saved receipt for this operation. You may explicitly retry the frozen account creation." })
    } catch {
      this.update({ creation: { ...creation, phase: "uncertain" },
        accountError: "Saved creation could not be checked. Creation stays locked; check again." })
    }
  }
  async retryAccountCreation() {
    const creation = this.state.creation
    if (this.locked || creation?.phase !== "absent") return
    this.update({ creation: { ...creation, phase: "pending" }, accountError: "", accountNotice: "" })
    await this.submitAccount(creation)
  }
  setMapping(patch: Partial<Mapping>) {
    if (this.locked) return
    this.invalidate({ ...this.state.setup, mapping: { ...this.state.setup.mapping, ...patch } })
  }
  async setFile(file?: File) {
    if (this.locked) return
    const generation = ++this.fileGeneration
    this.readingFile = !!file
    this.invalidate({ ...this.state.setup, source: "", filename: file?.name ?? "" })
    if (!file) return
    try {
      const source = await readImportFile(file)
      if (generation !== this.fileGeneration) return
      this.readingFile = false
      this.update({ setup: { ...this.state.setup, source }, busy: null })
    } catch {
      if (generation === this.fileGeneration) {
        this.readingFile = false
        this.update({ error: "Import must be UTF-8 CSV/TSV, at most 2 MB.", busy: null })
      }
    }
  }
  back() { this.update({ step: Math.max(0, this.state.step - 1) }) }
  async continue() {
    if (this.locked || this.readingFile) return
    if (this.state.step === 0) {
      if (!this.state.setup.source || !this.state.setup.accountId) {
        this.update({ error: "Choose a UTF-8 file and select an account." })
        return
      }
      this.update({ step: 1, error: "" })
    } else if (this.state.step === 1) {
      if (this.state.preview) this.update({ step: 2 })
      else await this.preview()
    } else if (this.state.step === 2 && this.state.preview && !this.state.preview.already_imported) {
      if (!this.state.selected.length) this.update({ error: "Select at least one row." })
      else this.update({ step: 3, error: "" })
    }
  }
  toggle(index: number) {
    if (this.locked || !this.state.preview || this.state.preview.already_imported) return
    this.update({ selected: this.state.selected.includes(index)
      ? this.state.selected.filter(value => value !== index) : [...this.state.selected, index] })
  }
  async preview() {
    if (this.locked || this.readingFile || !this.state.setup.accountId) return
    const generation = ++this.generation
    const setup = structuredClone(this.state.setup)
    this.update({ busy: "preview", preview: null, selected: [], error: "", notice: "" })
    try {
      const result = await this.api.previewImport(setup.source, setup.accountId!, setup.mapping)
      if (generation !== this.generation) return
      if (result.status === "ok") this.update({ preview: result.value, step: 2,
        selected: result.value.already_imported ? [] : result.value.rows.flatMap((row, index) => row.possible_duplicate ? [] : [index]),
        busy: null })
      else this.update({ error: "message" in result ? result.message : "Preview could not be loaded. Preview again.", busy: null })
    } catch {
      if (generation === this.generation) this.update({ error: "Check the mapping and preview again.", busy: null })
    }
  }
  async commit() {
    const { preview, setup, selected, step } = this.state
    if (this.locked || step !== 3 || !preview || preview.already_imported || !selected.length) return
    // Synchronous lock precedes every await; token and indices never follow later edits.
    this.locked = true
    const generation = this.generation
    const snapshot = structuredClone({ setup, preview, selected })
    this.update({ busy: "commit", error: "", notice: "" })
    try {
      const before = await this.api.transactions()
      if (before.status !== "ok" || generation !== this.generation) {
        this.locked = false
        this.update({ busy: null, preview: null, selected: [], step: 1, error: "Ledger baseline could not be checked, or setup changed. Preview again before importing." })
        return
      }
      const operation: FrozenOperation = { ...snapshot, before: before.value }
      this.update({ operation })
      const result = await this.api.commitImport(snapshot.preview.token, snapshot.selected)
      if (result.status === "ok" && result.value.imported === snapshot.selected.length) {
        this.locked = false
        this.update({ operation: null, busy: null, preview: null, selected: [], step: 0,
          setup: { ...this.state.setup, source: "", filename: "" },
          notice: `${result.value.imported} transactions imported from ${snapshot.setup.filename} into ${snapshot.setup.account}. Review their types and categories in Transactions. This file is finalized for this account.` })
      } else if (result.status === "rejected" || result.status === "conflict") {
        this.locked = false
        this.update({ operation: null, busy: null, preview: null, selected: [], step: 1, error: result.message })
      } else this.update({ busy: null, error: "Import outcome uncertain. Do not retry the old token. Check the saved ledger below." })
    } catch {
      if (this.state.operation) this.update({ busy: null, error: "Import outcome uncertain. Check the saved ledger before another import." })
      else {
        this.locked = false
        this.update({ busy: null, preview: null, selected: [], step: 1, error: "Ledger could not be checked. Nothing was submitted; preview again." })
      }
    }
  }
  async recover() {
    const operation = this.state.operation
    if (!operation || this.state.busy) return
    this.update({ busy: "recovery", error: "" })
    try {
      const [preview, ledger] = await Promise.all([
        this.api.previewImport(operation.setup.source, operation.setup.accountId!, operation.setup.mapping),
        this.api.transactions(),
      ])
      if (preview.status !== "ok" || ledger.status !== "ok") {
        this.update({ busy: null, error: "Verification failed. Outcome remains unresolved; imports stay locked. Check again." })
        return
      }
      this.locked = false
      ++this.generation
      if (preview.value.already_imported) {
        this.update({ busy: null, operation: null, preview: null, selected: [], step: 0,
          setup: { ...this.state.setup, source: "", filename: "" },
          notice: `The frozen file is finalized for account ${operation.setup.account}; never commit it again. ${verifyLedger(operation, ledger.value)}` })
      } else {
        // New token, no carried selections, explicit review; never replay old mutation.
        this.update({ busy: null, operation: null, setup: operation.setup, preview: preview.value,
          selected: [], step: 2, notice: "The frozen file is not finalized at this check. This is a NEW preview of the submitted setup, not a retry. Review and explicitly select rows again." })
      }
    } catch {
      this.update({ busy: null, error: "Verification failed. Outcome remains unresolved; imports stay locked. Check again." })
    }
  }
}
