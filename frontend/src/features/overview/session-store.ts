import { createDashboardClient } from "../../lib/api/dashboard-client.ts"
import { sameScope, type ContributionFilter, type Contributions, type Dashboard, type ReportScope } from "../../lib/api/dashboard.ts"
import { calendarMonth } from "../../lib/planning/calendar.ts"

type Loaded = { report: Dashboard }
type Drilldown = { filter: ContributionFilter; label: string; expectedTotal: number; snapshot: string
  scope: ReportScope; loaded: Contributions | null; offset: number; loading: boolean; error: string }
type State = { scope: ReportScope; category: string | null; loaded: Loaded | null; loading: boolean; error: string; drilldown: Drilldown | null }
export class OverviewSessionStore {
  private state: State = { scope: { month: calendarMonth(), include_irregular: false, basis: "actual" },
    category: null, loaded: null, loading: false, error: "", drilldown: null }
  private listeners = new Set<() => void>()
  private generation = 0
  private drillGeneration = 0
  private returnFocus: HTMLElement | null = null
  private api: ReturnType<typeof createDashboardClient>
  constructor(api = createDashboardClient()) { this.api = api }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private patch(update: Partial<State>) { this.state = { ...this.state, ...update }; this.listeners.forEach(listener => listener()) }
  setScope = (scope: ReportScope) => {
    this.drillGeneration++
    this.patch({ scope, drilldown: null })
    void this.load()
  }
  setCategory = (category: string | null) => this.patch({ category })
  load = async () => {
    const generation = ++this.generation, scope = { ...this.state.scope }
    this.drillGeneration++
    this.patch({ loading: true, error: "", drilldown: null })
    try {
      const result = await this.api.dashboard(scope)
      if (generation !== this.generation) return
      if (result.status !== "ok") {
        this.patch({ loading: false, error: result.status === "aborted" ? "Loading timed out. Retry the report." : "message" in result ? result.message : "Could not load spending." })
        return
      }
      if (!sameScope(result.value.scope, scope)) throw new Error("Wrong report scope")
      this.patch({ loaded: { report: result.value }, loading: false })
    } catch {
      if (generation === this.generation) this.patch({ loading: false, error: "The report could not be verified. Retry the selected filters." })
    }
  }
  openContributions = (filter: ContributionFilter, label: string, expectedTotal: number) => {
    const report = this.state.loaded?.report
    if (!report || this.state.loading || this.state.error || !sameScope(report.scope, this.state.scope)) return
    this.returnFocus = typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null
    this.patch({ drilldown: { filter, label, expectedTotal, snapshot: report.snapshot_id, scope: report.scope,
      loaded: null, offset: 0, loading: false, error: "" } })
    void this.loadContributions(0)
  }
  openMonthContributions = (selected: string, category: string | null, expectedTotal: number) => {
    const report = this.state.loaded?.report
    if (!report || this.state.loading || this.state.error || !sameScope(report.scope, this.state.scope)) return
    this.returnFocus = typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null
    this.patch({ drilldown: { filter: category ? { category } : {}, label: `${category ?? "Net spending"} · ${selected}`,
      expectedTotal, snapshot: report.snapshot_id, scope: { ...report.scope, month: selected },
      loaded: null, offset: 0, loading: false, error: "" } })
    void this.loadContributions(0)
  }
  closeContributions = () => {
    this.drillGeneration++
    this.patch({ drilldown: null })
    if (this.returnFocus?.isConnected) this.returnFocus.focus()
  }
  loadContributions = async (offset: number) => {
    const drill = this.state.drilldown
    if (!drill) return
    const generation = ++this.drillGeneration
    this.patch({ drilldown: { ...drill, offset, loading: true, error: "" } })
    const result = await this.api.contributions(drill.scope, drill.snapshot, drill.filter, offset)
    if (generation !== this.drillGeneration || !this.state.drilldown) return
    if (result.status === "ok" && result.value.total_cents === drill.expectedTotal) {
      this.patch({ drilldown: { ...drill, offset, loaded: result.value, loading: false, error: "" } })
    } else this.patch({ drilldown: { ...drill, offset, loaded: null, loading: false,
      error: "These contributions could not be verified against the loaded report. Refresh the report before opening them again." } })
  }
}
