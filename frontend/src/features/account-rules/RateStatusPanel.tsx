import { Button } from "@/components/ui/button"
import { useAccountRules } from "./session"
import { buttonClass, regionFocus } from "./styles"
import { longDay, stamp } from "./format"

export function RateStatusPanel() {
  const { store, state } = useAccountRules()
  const { phase, status, refreshing, failure, lastRefresh } = state.rates
  return <section aria-labelledby="rates-heading" className="min-w-0 space-y-3 rounded border p-4">
    <h3 id="rates-heading" className="font-semibold">Exchange rates stored on this computer</h3>
    <div role="status" data-focus="rates" tabIndex={-1} className={`min-w-0 space-y-2 break-words ${regionFocus}`}>
      {phase === "loading" && !status && <p>Checking stored rates…</p>}
      {phase === "error" && !status && <p>Stored rate status could not be loaded.</p>}
      {status && !status.available && <p>No Bank of Canada rates are stored yet. Expected charges for purchases in other currencies stay unavailable until you refresh.</p>}
      {status?.available && <p>
        Rates up to {longDay(status.last_date!)} ({status.observation_count} rates since {longDay(status.first_date!)}),
        downloaded {stamp(status.retrieved_at!)}.
      </p>}
      {status?.available && (status.holidays_available ? <p>
        Bank of Canada holidays known through {longDay(status.holiday_last_date!)}, downloaded {stamp(status.holidays_retrieved_at!)}.
        The Bank lists upcoming holidays only.
      </p> : <p>
        No Bank of Canada holidays are stored yet. Weekday purchases after {longDay(status.last_date!)} need a newer rate.
      </p>)}
      {status?.holiday_error && <p className="text-destructive" role="alert">{status.holiday_error}</p>}
      {refreshing && <p>Downloading the Bank of Canada rate table…</p>}
      {!refreshing && lastRefresh && !failure && <p>
        {lastRefresh.changed ? "New rates were stored." : "The Bank of Canada table has not changed."} Checked {stamp(lastRefresh.checked_at)}.
      </p>}
      {failure && <p className="text-destructive" role="alert">{failure}</p>}
    </div>
    <p className="text-sm text-muted-foreground">Refreshing downloads the public Bank of Canada rate table and holiday list. It sends no account names, dates or amounts.</p>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" className={buttonClass} disabled={refreshing}
        onClick={() => void store.refreshRates().then(() => document.querySelector<HTMLElement>('[data-focus="rates"]')?.focus())}>
        {refreshing ? "Refreshing rates…" : failure ? "Try refreshing again" : "Refresh rates"}
      </Button>
      {phase === "error" && !status && <Button variant="outline" className={buttonClass} onClick={() => void store.loadRates()}>Check stored rates again</Button>}
    </div>
  </section>
}
