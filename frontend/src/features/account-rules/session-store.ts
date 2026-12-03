import { createConversionRulesClient, type ConversionRulesClient } from "../../lib/api/conversion-rules-client.ts"
import { currencies, type Currency, type ExpectedCharge, type RateStatus, type Rule, type RulePayload, type RulesRead } from "../../lib/api/conversion-rules.ts"
import { payloadHash } from "../../lib/api/planning.ts"
import { ruleMatches } from "../../lib/api/conversion-rules.ts"
import { draftFromRule, draftPayload, draftProblem, formatMinor, isDirty, newDraft, overlapping, parseAmount, period, type Draft } from "./model.ts"

export type SaveOperation = {
  phase: "pending" | "uncertain" | "checking" | "absent"
  payload: RulePayload; accountName: string
}
export type Conflict =
  | { kind: "stale"; saved: Rule }
  | { kind: "overlap"; other: Rule }
  | { kind: "unknown" }
export type Calculation = {
  currency: Currency; date: string; amount: string
  phase: "idle" | "loading" | "ready" | "error"
  result: ExpectedCharge | null
  shown: { account: string; currency: Currency; date: string; amount_minor: number } | null
  message: string
}
export type RateState = {
  phase: "idle" | "loading" | "ready" | "error"; status: RateStatus | null
  refreshing: boolean; failure: string
  lastRefresh: { changed: boolean; checked_at: string } | null
}
export type AccountRulesState = {
  accountId: number | null
  load: "idle" | "loading" | "ready" | "error"; read: RulesRead | null
  drafts: Record<number, Draft>; problemShown: boolean
  save: SaveOperation | null; conflict: Conflict | null
  error: string; notice: string
  calc: Calculation; rates: RateState
}

const emptyCalc: Calculation = { currency: "USD", date: "", amount: "", phase: "idle", result: null, shown: null, message: "" }

export class AccountRulesStore {
  private state: AccountRulesState = {
    accountId: null, load: "idle", read: null, drafts: {}, problemShown: false,
    save: null, conflict: null, error: "", notice: "",
    calc: { ...emptyCalc },
    rates: { phase: "idle", status: null, refreshing: false, failure: "", lastRefresh: null },
  }
  private listeners = new Set<() => void>()
  private loadGeneration = 0
  private calcGeneration = 0
  private rateGeneration = 0
  private refreshing = false
  private submitting = false
  private api: ConversionRulesClient
  constructor(api: ConversionRulesClient = createConversionRulesClient()) { this.api = api }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private update(patch: Partial<AccountRulesState>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach(listener => listener())
  }
  private get draft(): Draft | undefined {
    return this.state.accountId === null ? undefined : this.state.drafts[this.state.accountId]
  }
  private setDraft(draft: Draft | null, extra: Partial<AccountRulesState> = {}) {
    const id = this.state.accountId
    if (id === null) return
    const drafts = { ...this.state.drafts }
    if (draft) drafts[id] = draft
    else delete drafts[id]
    this.update({ drafts, ...extra })
  }
  private clearCalculation(message = "") {
    ++this.calcGeneration
    this.update({ calc: { ...this.state.calc, phase: "idle", result: null, shown: null, message } })
  }
  private get locked() { return this.state.save !== null }

  async selectAccount(accountId: number | null) {
    if (this.locked || accountId === this.state.accountId) return
    ++this.loadGeneration
    this.clearCalculation()
    this.update({ accountId, read: null, conflict: null, error: "", notice: "", problemShown: false,
      load: accountId === null ? "idle" : "loading" })
    if (accountId !== null) await this.loadRules()
  }
  async loadRules() {
    const accountId = this.state.accountId
    if (accountId === null) return
    const generation = ++this.loadGeneration
    this.update({ load: this.state.read ? this.state.load : "loading", error: "" })
    const result = await this.api.rules(accountId).catch(() => null)
    if (generation !== this.loadGeneration || accountId !== this.state.accountId) return
    if (!result || result.status !== "ok") {
      this.update({ load: this.state.read ? "ready" : "error",
        error: "Saved rules could not be loaded. Any unsaved edits are still here. Try again." })
      return
    }
    this.update({ read: result.value, load: "ready",
      conflict: this.state.conflict?.kind === "unknown" ? null : this.state.conflict })
    this.reconcileDraft(result.value)
    this.clearCalculation()
  }
  private reconcileDraft(read: RulesRead) {
    const draft = this.draft
    if (!draft || draft.ruleId === null) return
    const saved = read.rules.find(rule => rule.rule_id === draft.ruleId)
    if (!saved || saved.revision === draft.baseRevision) return
    const base = read.history?.find(rule => rule.rule_id === draft.ruleId && rule.revision === draft.baseRevision)
    if (!isDirty(draft, base)) this.setDraft(draftFromRule(saved), { conflict: null })
    else this.update({ conflict: { kind: "stale", saved } })
  }

  startNew() {
    if (this.locked || this.state.accountId === null || this.state.read === null || this.draft) return
    this.setDraft(newDraft(), { notice: "", error: "", conflict: null, problemShown: false })
  }
  startEdit(ruleId: number) {
    const rule = this.state.read?.rules.find(item => item.rule_id === ruleId)
    if (this.locked || !rule || this.draft) return
    this.setDraft(draftFromRule(rule), { notice: "", error: "", conflict: null, problemShown: false })
  }
  setField(patch: Partial<Omit<Draft, "ruleId" | "baseRevision">>) {
    const draft = this.draft
    if (this.locked || !draft) return
    const conflict = this.state.conflict?.kind === "stale" ? this.state.conflict : null
    this.setDraft({ ...draft, ...patch }, { notice: "", error: "", conflict })
  }
  discard() {
    if (this.locked) return
    this.setDraft(null, { conflict: null, error: "", problemShown: false, notice: "Unsaved edits discarded. The saved rules are unchanged." })
  }
  /** Keeps the person's edits and makes them a change to the newest saved revision. */
  keepEditsOnSaved() {
    const draft = this.draft
    const conflict = this.state.conflict
    if (this.locked || !draft || conflict?.kind !== "stale") return
    this.setDraft({ ...draft, baseRevision: conflict.saved.revision }, { conflict: null, error: "" })
  }
  useSavedInstead() {
    const conflict = this.state.conflict
    if (this.locked || conflict?.kind !== "stale") return
    this.setDraft(draftFromRule(conflict.saved), { conflict: null, error: "" })
  }
  async save() {
    const draft = this.draft
    const read = this.state.read
    if (this.locked || !draft || !read || this.state.conflict || this.submitting) return
    if (draftProblem(draft)) { this.update({ problemShown: true }); return }
    const other = overlapping(read.rules, draft)
    if (other) { this.update({ conflict: { kind: "overlap", other }, problemShown: true }); return }
    const payload = draftPayload(read.account_id, draft, crypto.randomUUID().replaceAll("-", ""))
    this.update({ save: { phase: "pending", payload, accountName: read.account_name }, error: "", notice: "" })
    await this.submit()
  }
  private async submit() {
    const save = this.state.save
    if (!save || this.submitting) return
    this.submitting = true
    try {
      const result = await this.api.saveRule(save.payload).catch(() => null)
      if (!result || result.status === "uncertain" || result.status === "failed" || result.status === "aborted") {
        this.update({ save: { ...save, phase: "uncertain" },
          error: "The app did not confirm whether this rule was saved. Check before saving again." })
      } else if (result.status === "ok") {
        await this.finishSave(save, "Saved")
      } else if (result.status === "rejected") {
        this.update({ save: null, error: "The app rejected this rule. Check the dates and the fee, then save again.", problemShown: true })
      } else {
        await this.recoverConflict(save)
      }
    } finally { this.submitting = false }
  }
  private async finishSave(save: SaveOperation, verb: string) {
    const payload = save.payload
    if (this.state.accountId === payload.account_id) this.setDraft(null)
    else {
      const drafts = { ...this.state.drafts }
      delete drafts[payload.account_id]
      this.update({ drafts })
    }
    this.update({ save: null, conflict: null, error: "",
      notice: `${verb} rule for ${save.accountName}, ${period({ effective_from: payload.effective_from, effective_to: payload.effective_to })}.` })
    if (this.state.accountId === payload.account_id) await this.loadRules()
    this.clearCalculation()
  }
  /** A 409 may mean this exact operation already saved, so look for its receipt first. */
  private async recoverConflict(save: SaveOperation) {
    const receipt = await this.api.ruleOperation(save.payload.operation_id).catch(() => null)
    if (receipt?.status === "ok" && receipt.value.receipt &&
        receipt.value.receipt.payload_hash === await payloadHash(save.payload) &&
        ruleMatches(receipt.value.receipt.result, save.payload)) {
      await this.finishSave(save, "Saved")
      return
    }
    this.update({ save: null })
    await this.loadRules()
    if (this.state.conflict) return
    const draft = this.draft
    const other = draft && this.state.read ? overlapping(this.state.read.rules, draft) : undefined
    this.update({ conflict: other ? { kind: "overlap", other } : { kind: "unknown" } })
  }
  async checkSave() {
    const save = this.state.save
    if (!save || save.phase !== "uncertain" || this.submitting) return
    this.update({ save: { ...save, phase: "checking" }, error: "" })
    const receipt = await this.api.ruleOperation(save.payload.operation_id).catch(() => null)
    if (this.state.save !== null && this.state.save.payload.operation_id !== save.payload.operation_id) return
    if (!receipt || receipt.status !== "ok") {
      this.update({ save: { ...save, phase: "uncertain" }, error: "The saved rule could not be checked. Check again." })
      return
    }
    const saved = receipt.value.receipt
    if (!saved) {
      this.update({ save: { ...save, phase: "absent" },
        notice: "This rule was not saved. You can send the same save again." })
      return
    }
    if (saved.payload_hash === await payloadHash(save.payload) && ruleMatches(saved.result, save.payload)) {
      await this.finishSave(save, "Confirmed saved")
    } else {
      this.update({ save: { ...save, phase: "uncertain" }, error: "The saved operation does not match this rule. Do not retry; reload the saved rules." })
    }
  }
  async retrySave() {
    const save = this.state.save
    if (!save || save.phase !== "absent" || this.submitting) return
    this.update({ save: { ...save, phase: "pending" }, error: "", notice: "" })
    await this.submit()
  }

  setCalc(patch: Partial<Pick<Calculation, "currency" | "date" | "amount">>) {
    if (patch.currency && !currencies.includes(patch.currency)) return
    ++this.calcGeneration
    this.update({ calc: { ...this.state.calc, ...patch, phase: "idle", result: null, shown: null, message: "" } })
  }
  async calculate() {
    const { accountId, read, calc } = this.state
    if (accountId === null || !read) return
    const amount = parseAmount(calc.amount, calc.currency)
    if (!calc.date || !/^\d{4}-\d{2}-\d{2}$/.test(calc.date)) {
      this.update({ calc: { ...calc, phase: "error", message: "Enter the purchase date." } }); return
    }
    if (amount === null) {
      this.update({ calc: { ...calc, phase: "error",
        message: `Enter a purchase amount in ${calc.currency}, for example ${calc.currency === "JPY" ? "1500" : "12.34"}.` } }); return
    }
    const generation = ++this.calcGeneration
    const shown = { account: read.account_name, currency: calc.currency, date: calc.date, amount_minor: amount }
    this.update({ calc: { ...calc, phase: "loading", result: null, shown, message: "" } })
    const result = await this.api.expectedCharge({ account_id: accountId, date: calc.date,
      currency: calc.currency, amount_minor: -amount }).catch(() => null)
    if (generation !== this.calcGeneration) return
    if (!result || result.status !== "ok") {
      this.update({ calc: { ...this.state.calc, phase: "error", result: null,
        message: "The expected charge could not be calculated. Nothing was saved. Try again." } })
      return
    }
    this.update({ calc: { ...this.state.calc, phase: "ready", result: result.value, shown, message: "" } })
  }

  async loadRates() {
    const generation = ++this.rateGeneration
    this.update({ rates: { ...this.state.rates, phase: this.state.rates.status ? "ready" : "loading" } })
    const result = await this.api.rateStatus().catch(() => null)
    if (generation !== this.rateGeneration || this.refreshing) return
    if (!result || result.status !== "ok") {
      this.update({ rates: { ...this.state.rates, phase: this.state.rates.status ? "ready" : "error",
        failure: "Stored rate status could not be loaded." } })
      return
    }
    this.update({ rates: { ...this.state.rates, phase: "ready", status: result.value, failure: "" } })
  }
  async refreshRates() {
    if (this.refreshing) return
    this.refreshing = true
    ++this.rateGeneration
    this.update({ rates: { ...this.state.rates, refreshing: true, failure: "" } })
    try {
      const result = await this.api.refreshRates().catch(() => null)
      if (result?.status === "ok") {
        const value = result.value
        this.update({ rates: { phase: "ready", status: value.cache, refreshing: false,
          failure: value.refreshed ? "" : value.error ?? "",
          lastRefresh: value.refreshed ? { changed: value.changed, checked_at: value.checked_at! } : this.state.rates.lastRefresh } })
      } else {
        this.update({ rates: { ...this.state.rates, refreshing: false,
          failure: "The local app did not answer the refresh. Stored rates were not changed. Try again." } })
      }
    } finally {
      this.refreshing = false
      this.clearCalculation()
    }
  }
}

export function expectedSentence(calc: Calculation) {
  const result = calc.result
  if (!result || !calc.shown || result.status !== "available" || result.expected_amount_minor === null || !result.expected_currency) return ""
  const paid = formatMinor(calc.shown.amount_minor, calc.shown.currency)
  const charge = formatMinor(result.expected_amount_minor, result.expected_currency)
  return result.method === "same_currency"
    ? `A ${paid} purchase on ${calc.shown.date} is expected to post as ${charge} on ${calc.shown.account}. No conversion applies.`
    : `A ${paid} purchase on ${calc.shown.date} is expected to post as ${charge} on ${calc.shown.account}.`
}
