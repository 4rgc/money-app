import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Alert } from "@/components/ui/alert"
import { validCoveredRange, type ImportRange } from "../../lib/api/ledger.ts"
import { CoverageTimeline } from "./CoverageTimeline"
import type { ImportsSessionStore, ImportsState } from "./session-store.ts"

function RangeRow({ range, store, busy }: { range: ImportRange; store: ImportsSessionStore; busy: boolean }) {
  const [draft, setDraft] = useState<{ from: string; to: string } | null>(null)
  const id = `range-${range.import_id}`
  return <li className="space-y-2 p-2 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="break-words">{range.account}</span>
      <span>{range.covered_from} to {range.covered_to}{range.inferred ? " (inferred)" : ""}</span>
      {!draft && <Button variant="outline" className="min-h-11" disabled={busy} aria-label={`Edit dates for ${range.account}, ${range.covered_from} to ${range.covered_to}`}
        onClick={() => setDraft({ from: range.covered_from, to: range.covered_to })}>Edit dates</Button>}
    </div>
    {draft && <div className="flex flex-wrap items-center gap-2">
      <Label htmlFor={`${id}-from`}>From</Label>
      <Input id={`${id}-from`} type="date" className="w-auto" value={draft.from} onChange={event => setDraft({ ...draft, from: event.target.value })} />
      <Label htmlFor={`${id}-to`}>to</Label>
      <Input id={`${id}-to`} type="date" className="w-auto" value={draft.to} onChange={event => setDraft({ ...draft, to: event.target.value })} />
      <Button className="min-h-11" disabled={busy || !validCoveredRange(draft)}
        onClick={() => void store.editRange(range, draft).then(() => setDraft(null))}>Save dates</Button>
      <Button variant="outline" className="min-h-11" disabled={busy} onClick={() => setDraft(null)}>Cancel</Button>
    </div>}
  </li>
}

export function CoveredDates({ state, store }: { state: ImportsState; store: ImportsSessionStore }) {
  const [accountId, setAccountId] = useState(0)
  const [stop, setStop] = useState("")
  const busy = state.coverageBusy
  return <><CoverageTimeline timeline={state.timeline} />
  <section aria-labelledby="covered-ranges" className="space-y-2">
    <h2 id="covered-ranges" className="text-lg font-semibold">Covered dates</h2>
    {state.rangesState === "error" && <Alert variant="destructive">Covered dates could not be loaded. <Button variant="outline" onClick={() => void store.loadRanges()}>Retry</Button></Alert>}
    {state.rangesState === "ready" && !state.ranges.length && <p className="text-sm text-muted-foreground">No imports yet.</p>}
    {state.ranges.length > 0 && <ul className="divide-y rounded border">{state.ranges.map(range =>
      <RangeRow key={`${range.import_id}-${range.revision}`} range={range} store={store} busy={busy} />)}</ul>}
    {state.coverageNotice && <p role="status" className="text-sm">{state.coverageNotice}</p>}
    <fieldset className="space-y-2" disabled={busy}>
      <legend className="font-medium">Close an account</legend>
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor="close-account">Account</Label>
        <select id="close-account" className="min-h-11 rounded border bg-background px-2" value={accountId} onChange={event => setAccountId(Number(event.target.value))}>
          <option value={0}>Choose an account</option>
          {state.accounts.filter(account => account.account_type === "regular").map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
        </select>
        <Label htmlFor="close-stop">Stop date</Label>
        <Input id="close-stop" type="date" className="w-auto" value={stop} onChange={event => setStop(event.target.value)} />
        <Button className="min-h-11" disabled={!accountId || !validCoveredRange({ from: stop, to: stop })}
          onClick={() => void store.closeAccount(accountId, stop)}>Close account</Button>
      </div>
      <p className="text-sm text-muted-foreground">After the stop date the account counts toward no month's completeness. Earlier coverage stays.</p>
      {state.closures.length > 0 && <ul className="text-sm">{state.closures.map(item =>
        <li key={item.account_id}>{item.account} closed on {item.closed_on}</li>)}</ul>}
    </fieldset>
  </section></>
}
