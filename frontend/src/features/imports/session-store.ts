import { createApiClient } from "../../lib/api/client.ts"
import { initialSetup, paypalImportDigest, readImportFile, verifyLedger, type FrozenOperation, type ImportAdapter, type Mapping, type Preview, type Setup } from "./model.ts"
import type { ApiResult } from "../../lib/api/transport.ts"
import type { Account } from "../../lib/api/accounts.ts"
import type { AccountClosure, AccountTimeline, CoveredRange, ImportRange, Transaction } from "../../lib/api/ledger.ts"

type Client = Pick<ReturnType<typeof createApiClient>, "previewImport" | "commitImport" | "transactions" | "accounts" | "createAccount" | "accountCreation" | "importStatus" | "importRanges" | "coverageTimeline" | "accountClosures" | "editImportRange" | "closeAccount">
type Creation = { name: string; account_type: "regular" | "paypal"; operation_id: string; choice: number; phase: "pending" | "uncertain" | "checking" | "absent" }
export type ImportsState = {
  setup: Setup; step: number; preview: Preview | null; selected: number[]
  busy: "file" | "preview" | "commit" | "recovery" | null
  error: string; notice: string; operation: FrozenOperation | null
  accounts: Account[]; accountList: "idle" | "loading" | "ready" | "error"
  accountError: string; accountNotice: string; newAccount: boolean; accountName: string
  creation: Creation | null; existingAccount: Account | null
  coversEdit: (CoveredRange & { token: string }) | null
  ranges: ImportRange[]; rangesState: "idle" | "loading" | "ready" | "error"
  timeline: AccountTimeline[]; closures: AccountClosure[]; coverageNotice: string; coverageBusy: boolean
}

export class ImportsSessionStore {
  private state: ImportsState = {
    setup: structuredClone(initialSetup), step: 0, preview: null, selected: [],
    busy: null, error: "", notice: "", operation: null,
    accounts: [], accountList: "idle", accountError: "", accountNotice: "",
    newAccount: false, accountName: "", creation: null, existingAccount: null,
    coversEdit: null, ranges: [], rangesState: "idle", timeline: [], closures: [], coverageNotice: "", coverageBusy: false,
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
    if (accountId !== null && (!account || account.account_type !== (this.state.setup.adapter === "paypal" ? "paypal" : "regular"))) return
    ++this.choice
    this.invalidate({ ...this.state.setup, account: account?.name ?? "", accountId: account?.id ?? null })
  }
  setAdapter(adapter: ImportAdapter) {
    if (this.locked || this.state.creation || adapter === this.state.setup.adapter) return
    const account = this.state.accounts.find(item => item.id === this.state.setup.accountId)
    const compatible = account?.account_type === (adapter === "paypal" ? "paypal" : "regular")
    ++this.choice
    this.invalidate({
      ...this.state.setup, adapter,
      account: compatible ? account!.name : "", accountId: compatible ? account!.id : null,
      mapping: adapter === "paypal"
        ? { ...this.state.setup.mapping, date: "Date", description: "Description", amount: "Gross", expense_positive: false, institution: "" }
        : { ...this.state.setup.mapping, ...initialSetup.mapping },
    })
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
    if (account && account.account_type === (this.state.setup.adapter === "paypal" ? "paypal" : "regular") && !this.locked) {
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
    const creation: Creation = { name, account_type: this.state.setup.adapter === "paypal" ? "paypal" : "regular", operation_id, choice: this.choice, phase: "pending" }
    this.update({ creation, accountName: name, accountError: "", accountNotice: "", existingAccount: null })
    await this.submitAccount(creation)
  }
  private async submitAccount(creation: Creation) {
    try {
      const result = await this.api.createAccount(creation.name, creation.operation_id, creation.account_type)
      if (result.status === "ok") {
        if (result.value.account.name !== creation.name ||
            (result.value.status === "created" && result.value.account.account_type !== creation.account_type) ||
            (result.value.status === "created" && result.value.operation_id !== creation.operation_id)) throw new Error()
        if (result.value.status === "created") this.acknowledgeAccount(result.value.account, creation)
        else {
          this.rememberAccount(result.value.account)
          this.update({ creation: null, existingAccount: result.value.account,
            accountNotice: result.value.account.account_type === creation.account_type
              ? "An account with this exact name already exists. Select it explicitly to use it."
              : `An account with this exact name exists as ${result.value.account.account_type}. It cannot be used for this import format.` })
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
          (result.value.account && (result.value.account.name !== creation.name || result.value.account.account_type !== creation.account_type))) throw new Error()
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
  back() {
    if (this.locked && this.state.operation?.setup.adapter === "paypal" && this.state.busy === "recovery") return
    this.update({ step: Math.max(0, this.state.step - 1) })
  }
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
      if (this.state.preview.adapter === "paypal" &&
          (this.state.selected.length !== this.state.preview.groups.length ||
           this.state.selected.some((value, index) => value !== index))) {
        this.update({ error: "PayPal imports include every preview group together. Preview again before continuing." })
        return
      }
      if (!this.state.selected.length) this.update({ error: "Select at least one row." })
      else this.update({ step: 3, error: "" })
    }
  }
  toggle(index: number) {
    if (this.locked || !this.state.preview || this.state.preview.already_imported || this.state.preview.adapter === "paypal") return
    this.update({ selected: this.state.selected.includes(index)
      ? this.state.selected.filter(value => value !== index) : [...this.state.selected, index] })
  }
  async preview() {
    if (this.locked || this.readingFile || !this.state.setup.accountId) return
    const generation = ++this.generation
    const setup = structuredClone(this.state.setup)
    this.update({ busy: "preview", preview: null, selected: [], error: "", notice: "" })
    try {
      const mapping = setup.adapter === "paypal"
        ? { adapter: "paypal", date_format: setup.mapping.date_format }
        : setup.mapping
      const result = await this.api.previewImport(setup.source, setup.accountId!, mapping)
      if (generation !== this.generation) return
      if (result.status === "ok" && ((setup.adapter === "paypal") === (result.value.adapter === "paypal"))) this.update({ preview: result.value, step: 2,
        selected: result.value.already_imported ? [] : result.value.adapter === "paypal"
          ? result.value.groups.map((_, index) => index)
          : result.value.rows.flatMap((row, index) => row.possible_duplicate ? [] : [index]),
        busy: null })
      else if (result.status === "ok") this.update({ error: "The local service returned a preview for a different import format. Preview again.", busy: null })
      else this.update({ error: "message" in result ? result.message : "Preview could not be loaded. Preview again.", busy: null })
    } catch {
      if (generation === this.generation) this.update({ error: "Check the mapping and preview again.", busy: null })
    }
  }
  covers(): CoveredRange | undefined {
    const { preview, coversEdit } = this.state
    if (!preview || preview.adapter === "paypal") return undefined
    return coversEdit?.token === preview.token ? { from: coversEdit.from, to: coversEdit.to } : preview.covers
  }
  setCovers(patch: Partial<CoveredRange>) {
    const { preview } = this.state
    if (this.locked || !preview || preview.adapter === "paypal") return
    this.update({ coversEdit: { ...this.covers()!, ...patch, token: preview.token } })
  }
  async loadRanges() {
    this.update({ rangesState: "loading" })
    const [result, closures, timeline] = await Promise.all([this.api.importRanges(), this.api.accountClosures(), this.api.coverageTimeline()])
    this.update(result.status === "ok" && closures.status === "ok" && timeline.status === "ok"
      ? { ranges: result.value, closures: closures.value, timeline: timeline.value, rangesState: "ready" } : { rangesState: "error" })
  }
  // One write at a time; an unknown outcome is never replayed, the reload shows what is stored.
  private async coverageWrite(write: (operationId: string) => Promise<ApiResult<unknown>>, done: string) {
    if (this.state.coverageBusy) return
    this.update({ coverageBusy: true, coverageNotice: "" })
    const result = await write(crypto.randomUUID().replaceAll("-", ""))
    const notice = result.status === "ok" ? done
      : result.status === "uncertain" ? "The result is unknown. Check the list below before trying again."
      : result.status === "aborted" ? "Cancelled." : result.message
    await this.loadRanges()
    this.update({ coverageBusy: false, coverageNotice: notice })
  }
  editRange(range: ImportRange, covers: CoveredRange) {
    return this.coverageWrite(id => this.api.editImportRange(range.import_id, covers, range.revision, id), "Dates saved.")
  }
  closeAccount(accountId: number, closedOn: string) {
    const revision = this.state.closures.find(item => item.account_id === accountId)?.revision ?? 0
    return this.coverageWrite(id => this.api.closeAccount(accountId, closedOn, revision, id), "Account closed.")
  }
  async commit() {
    const { preview, setup, selected, step } = this.state
    if (this.locked || step !== 3 || !preview || preview.already_imported || !selected.length) return
    if (preview.adapter === "paypal" &&
        (selected.length !== preview.groups.length || selected.some((value, index) => value !== index))) {
      this.update({ error: "PayPal imports include every preview group together. Preview again before importing." })
      return
    }
    // Synchronous lock precedes every await; token and indices never follow later edits.
    this.locked = true
    const generation = this.generation
    const covers = this.covers()
    const snapshot = structuredClone({ setup, preview, selected })
    this.update({ busy: "commit", error: "", notice: "" })
    try {
      const before = snapshot.setup.adapter === "paypal" ? { status: "ok" as const, value: [] as Transaction[] } : await this.api.transactions()
      if (before.status !== "ok" || generation !== this.generation) {
        this.locked = false
        this.update({ busy: null, preview: null, selected: [], step: 1, error: "Ledger baseline could not be checked, or setup changed. Preview again before importing." })
        return
      }
      const digest = snapshot.setup.adapter === "paypal" ? await paypalImportDigest(snapshot.setup.account, snapshot.setup.source) : ""
      const operation: FrozenOperation = { ...snapshot, before: before.value, digest }
      this.update({ operation })
      const result = await this.api.commitImport(snapshot.preview.token, snapshot.selected, covers)
      if (result.status === "ok" &&
          (snapshot.setup.adapter === "paypal" || result.value.imported === snapshot.selected.length)) {
        this.locked = false
        void this.loadRanges()
        if (snapshot.setup.adapter === "paypal" && typeof window !== "undefined")
          window.dispatchEvent(new Event("paypal-import-finalized"))
        this.update({ operation: null, busy: null, preview: null, selected: [], step: 0,
          setup: { ...this.state.setup, source: "", filename: "" },
          notice: snapshot.setup.adapter === "paypal"
            ? `PayPal import finalized for ${snapshot.setup.account}. Review merchant purchases and refunds through the existing Review workflow. This file is finalized for this account.`
            : `${result.value.imported} transactions imported from ${snapshot.setup.filename} into ${snapshot.setup.account}. Review their types and categories in Transactions. This file is finalized for this account.` })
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
    const generation = this.generation
    const isCurrent = () => this.state.operation === operation &&
      this.generation === generation && this.state.busy === "recovery"
    try {
      if (operation.setup.adapter === "paypal") {
        const digest = operation.digest ?? await paypalImportDigest(operation.setup.account, operation.setup.source)
        const status = await this.api.importStatus(operation.setup.accountId!, digest)
        if (!isCurrent()) return
        if (status.status !== "ok" || (status.value.adapter !== null && status.value.adapter !== "paypal")) {
          this.update({ busy: null, error: "Verification failed. Outcome remains unresolved; imports stay locked. Check again." })
          return
        }
        if (status.value.finalized && status.value.adapter === "paypal") {
          if (!isCurrent()) return
          this.locked = false
          ++this.generation
          this.update({ busy: null, operation: null, preview: null, selected: [], step: 0,
            setup: { ...this.state.setup, source: "", filename: "" },
            notice: `The frozen PayPal file is finalized for account ${operation.setup.account}. This confirms file status, not which tab or selection finalized it. Do not commit it again.` })
          if (typeof window !== "undefined") window.dispatchEvent(new Event("paypal-import-finalized"))
        } else {
          const mapping = { adapter: "paypal", date_format: operation.setup.mapping.date_format }
          const preview = await this.api.previewImport(operation.setup.source, operation.setup.accountId!, mapping)
          if (!isCurrent()) return
          if (preview.status !== "ok" || preview.value.adapter !== "paypal" || preview.value.already_imported) {
            this.update({ busy: null, operation, error: "A new PayPal preview could not verify the file status. Imports stay locked; check again." })
            return
          }
          this.locked = false
          this.update({ busy: null, operation: null, setup: operation.setup, preview: preview.value,
            selected: preview.value.groups.map((_, index) => index), step: 2,
            notice: "The frozen PayPal file was not finalized at this check. A new preview is ready. Review the groups and explicitly commit again." })
        }
        return
      }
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
      if (operation.setup.adapter !== "paypal" || isCurrent())
        this.update({ busy: null, error: "Verification failed. Outcome remains unresolved; imports stay locked. Check again." })
    }
  }
}
