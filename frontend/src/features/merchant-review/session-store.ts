import type { ApiResult } from "../../lib/api/transport.ts"
import { emptyDraft, recoveryMatches, type Action, type Draft, type MerchantApi, type State } from "./model.ts"

/** App-lifetime memory only. No browser caches, storage, or mutation replay. */
export class MerchantReviewSession {
  private state: State = {
    info: null, groups: [], total: 0, status: "pending", country: "", offset: 0,
    selected: "", drafts: {}, options: null, optionsSearch: "", loading: false,
    optionsLoading: false, message: "", write: null, recovering: false,
  }
  private listeners = new Set<() => void>()
  private listRequest = 0
  private optionRequest = 0
  private api: MerchantApi
  constructor(api: MerchantApi) { this.api = api }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private set(patch: Partial<State>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach(listener => listener())
  }
  private async request<T>(call: () => Promise<ApiResult<T>>): Promise<ApiResult<T>> {
    try { return await call() }
    catch { return { status: "failed", message: "The local request could not be verified.", retryable: true } }
  }
  draft = (id = this.state.selected) => this.state.drafts[id] ?? emptyDraft()
  private clearChoice() {
    const id = this.state.selected
    if (id) this.set({ drafts: { ...this.state.drafts, [id]: { ...this.draft(id), candidate: "", acknowledged: false } } })
  }
  private invalidateOptions() {
    this.optionRequest++
    this.clearChoice()
    this.set({ options: null, optionsLoading: false })
  }
  edit = (patch: Partial<Draft>) => {
    if (this.state.write || this.state.loading) return
    if (patch.search !== undefined) {
      this.invalidateOptions()
    } else if (patch.candidate !== undefined || patch.knownGroup !== undefined || patch.evaluationGroup !== undefined || patch.name !== undefined) {
      patch = { ...patch, acknowledged: false }
    }
    const id = this.state.selected
    this.set({ drafts: { ...this.state.drafts, [id]: { ...this.draft(id), ...patch } } })
  }
  select = (id: string) => {
    if (this.state.write || !this.state.groups.some(group => group.id === id)) return
    this.invalidateOptions()
    this.set({ selected: id, message: "" })
  }
  filter = (status: string, country: string, offset = 0) => {
    if (this.state.write) return
    this.invalidateOptions()
    this.set({ status, country, offset, selected: "", groups: [], message: "" })
    void this.load()
  }
  load = async () => {
    if (this.state.write) return
    const number = ++this.listRequest
    this.invalidateOptions()
    this.set({ loading: true })
    const { status, country, offset } = this.state
    const [info, groups] = await Promise.all([
      this.request(() => this.api.merchantReviewInfo()),
      this.request(() => this.api.merchantReviewGroups(status, country, offset, 20)),
    ])
    if (number !== this.listRequest) return
    if (info.status !== "ok") {
      this.set({ loading: false, message: "Could not load merchant review setup. Retry the local service.", groups: [], info: null })
      return
    }
    if (!info.value.setup.configured) {
      this.set({ info: info.value, groups: [], total: 0, selected: "", loading: false, drafts: {} })
      return
    }
    if (groups.status !== "ok") {
      this.set({ info: info.value, loading: false, groups: [], message: "Could not load current groups. Refresh and retry." })
      return
    }
    const selected = groups.value.groups.some(group => group.id === this.state.selected)
      ? this.state.selected : groups.value.groups[0]?.id ?? ""
    this.set({ info: info.value, groups: groups.value.groups, total: groups.value.total, selected, loading: false })
  }
  loadOptions = async (search = this.draft().search.trim()) => {
    if (this.state.write || this.state.loading || !this.state.selected) return
    this.invalidateOptions()
    const number = ++this.optionRequest
    const id = this.state.selected
    this.set({ optionsLoading: true, message: "" })
    const result = await this.request(() => this.api.merchantOptions(id, search))
    if (number !== this.optionRequest || id !== this.state.selected) return
    if (result.status !== "ok" || result.value.id !== id) {
      this.set({ optionsLoading: false, message: "Could not load current suggestions. Retry loading options." })
      return
    }
    const group = this.state.groups.find(group => group.id === id)
    if (result.value.revision !== group?.revision) {
      this.set({ optionsLoading: false, message: "This group changed elsewhere. Refresh groups before deciding." })
      return
    }
    const ids = new Set(result.value.merchant_groups.map(group => group.id))
    const draft = this.draft()
    this.set({
      options: result.value, optionsSearch: search, optionsLoading: false,
      drafts: { ...this.state.drafts, [id]: { ...draft,
        knownGroup: ids.has(draft.knownGroup) ? draft.knownGroup : "",
        evaluationGroup: ids.has(draft.evaluationGroup) ? draft.evaluationGroup : "",
      } },
    })
  }
  decide = async (action: Action) => {
    const state = this.state
    const group = state.groups.find(group => group.id === state.selected)
    const draft = this.draft()
    if (state.write || state.loading || state.optionsLoading || !group ||
      (group.confirmed_occurrences > 0 && !draft.acknowledged)) return
    if (action === "confirm_candidate" && (!state.options || state.optionsSearch !== draft.search.trim() ||
      !state.options.candidates.some(candidate => candidate.id === draft.candidate))) return
    if (action === "missing_merchant" && !draft.name.trim() && !draft.knownGroup) return
    const identity = action === "confirm_candidate" ? draft.evaluationGroup : action === "missing_merchant" ? draft.knownGroup : ""
    const write = {
      id: group.id, action, revision: group.revision, name: draft.name.trim(),
      group: identity, status: "pending" as const,
    }
    const payload = {
      group_id: group.id, expected_revision: group.revision, action,
      acknowledge_replacement: draft.acknowledged,
      ...(state.options ? { snapshot: state.options.snapshot } : {}),
      ...(state.optionsSearch && state.options ? { search: state.optionsSearch } : {}),
      ...(action === "confirm_candidate" ? { candidate_id: draft.candidate } : {}),
      ...(action === "missing_merchant" ? { merchant_name: draft.name.trim() } : {}),
      ...(identity ? { merchant_group_id: identity } : {}),
    }
    this.optionRequest++
    this.listRequest++
    this.set({ write, message: "Saving…", optionsLoading: false })
    const result = await this.request(() => this.api.decideMerchant(payload))
    const acknowledged = result.status === "ok" && result.value.revision === group.revision + 1 &&
      (action === "confirm_candidate"
        ? result.value.status === "confirmed" && result.value.merchant_id === draft.candidate
        : result.value.status === "uncertain" &&
          (action !== "missing_merchant" || result.value.reason === "known_merchant_unlinked"))
    if (acknowledged) {
      const drafts = { ...this.state.drafts }
      delete drafts[group.id]
      this.set({ write: null, drafts, message: action === "missing_merchant"
        ? "Merchant name saved; exact location still needs linking. Not retrieval gold."
        : action === "uncertain" ? "Marked uncertain; excluded from confirmed labels." : "Exact local-index identity confirmed.",
        ...(action === "missing_merchant" ? { status: "uncertain", offset: 0 } : {}) })
      await this.load()
    } else if (result.status === "conflict") {
      this.set({ write: null, message: "This group or its suggestions changed. Your entered merchant name and search are retained; refresh and choose a fresh candidate." })
      this.invalidateOptions()
      await this.load()
    } else if (result.status === "rejected") {
      this.set({ write: null, message: `${result.message} Check the name and selected saved identity, then refresh options.` })
    } else {
      this.set({ write: { ...write, status: "uncertain" }, options: null,
        message: "Save outcome unknown. Do not repeat this decision. Reload actual current state to check it; the editor remains locked." })
    }
  }
  recover = async () => {
    const write = this.state.write
    if (!write || write.status !== "uncertain" || this.state.recovering) return
    this.set({ recovering: true })
    // There is no GET-by-ID endpoint: inspect actual all-status pages, never replay.
    let found
    let complete = true
    for (let offset = 0; offset <= 1_000_000; offset += 20) {
      const result = await this.request(() => this.api.merchantReviewGroups("all", "", offset, 20))
      if (result.status !== "ok") { complete = false; break }
      found = result.value.groups.find(group => group.id === write.id)
      if (found || offset + 20 >= result.value.total) break
    }
    const options = await this.request(() => this.api.merchantOptions(write.id))
    if (complete && found && options.status === "ok" &&
      options.value.revision === found.revision && recoveryMatches(write, found)) {
      const drafts = { ...this.state.drafts }
      delete drafts[write.id]
      this.set({ recovering: false, write: null, drafts,
        message: "Current saved state matches the intended decision. No write was repeated." })
      await this.load()
    } else {
      this.set({ recovering: false, message: "Could not reliably verify the intended identity from current group/options state. No write was repeated. This editor stays locked; inspect the local workspace before starting a new session." })
    }
  }
  export = () => this.request(() => this.api.exportMerchantReview())
}
