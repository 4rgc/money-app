import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Alert } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { createApiClient } from "@/lib/api/client"
import type { PayPalGroupDetail } from "@/lib/api/ledger-client"
import { formatCadCents } from "@/lib/money/cad"
import { GroupPurchases } from "./matching/GroupPurchases"
import { PayPalReprocessingControls } from "./PayPalReprocessing"
import { paypalProblemLabel } from "./paypal-problem-label"

function requestedGroup(): string {
  const query = window.location.hash.split("?")[1] ?? ""
  return new URLSearchParams(query).get("paypal-group") ?? ""
}

export function PayPalGroupInspector() {
  const [groupId, setGroupId] = useState(requestedGroup)
  const [state, setState] = useState<{ requestKey: string; error: string; group: PayPalGroupDetail | null }>({
    requestKey: "", error: "", group: null,
  })
  const [attempt, setAttempt] = useState(0)
  const api = useMemo(() => createApiClient(), [])
  const generation = useRef(0)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const sync = () => setGroupId(requestedGroup())
    window.addEventListener("hashchange", sync)
    return () => window.removeEventListener("hashchange", sync)
  }, [])
  useEffect(() => {
    const refresh = (event: Event) => {
      if ((event as CustomEvent<string[]>).detail.includes(groupId)) setAttempt(value => value + 1)
    }
    window.addEventListener("paypal-reprocessed", refresh)
    return () => window.removeEventListener("paypal-reprocessed", refresh)
  }, [groupId])
  useEffect(() => {
    if (!groupId) return
    const current = ++generation.current
    const requestKey = `${groupId}:${attempt}`
    let cancelled = false
    void api.paypalGroup(groupId).then(result => {
      if (cancelled || generation.current !== current) return
      if (result.status === "ok" && result.value.id === groupId)
        setState({ requestKey, error: "", group: result.value })
      else setState({ requestKey, error: "This retained PayPal group could not be loaded. Retry to check the current evidence.", group: null })
    }).catch(() => {
      if (!cancelled && generation.current === current)
        setState({ requestKey, error: "This retained PayPal group could not be loaded. Retry to check the current evidence.", group: null })
    })
    return () => { cancelled = true }
  }, [api, groupId, attempt])
  useLayoutEffect(() => {
    if (state.group?.id !== groupId) return
    const active = document.activeElement
    if (active === document.body || active === document.getElementById("main-heading"))
      heading.current?.focus()
  }, [groupId, state.group])

  if (!groupId) return null
  const requestKey = `${groupId}:${attempt}`
  const loading = state.requestKey !== requestKey
  return <section aria-labelledby="paypal-group-heading" className="min-w-0 space-y-3 rounded-md border p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 ref={heading} id="paypal-group-heading" tabIndex={-1} className="font-semibold focus-visible:outline-2 focus-visible:outline-foreground">Retained PayPal group</h2>
      <a className="inline-flex min-h-11 items-center underline underline-offset-4" href="#review">Return to Review</a>
    </div>
    {loading && <p role="status">Loading retained group evidence…</p>}
    {state.requestKey === requestKey && state.error && <Alert role="alert">{state.error}
      <Button variant="outline" className="ml-2 min-h-11" onClick={() => setAttempt(value => value + 1)}>Retry</Button>
    </Alert>}
    {state.requestKey === requestKey && state.group?.id === groupId && <>
      <p className="break-words">{state.group.status} · {state.group.kind} · {state.group.account} · {state.group.date}{state.group.time ? ` ${state.group.time} ${state.group.timezone}` : ""}</p>
      <p>{state.group.summary}</p>
      {state.group.reason && <Alert><strong>{paypalProblemLabel(state.group.problem_kind)}</strong><p>{state.group.reason}</p></Alert>}
      {state.group.amount_cents !== null && <p>CAD amount: {formatCadCents(state.group.amount_cents)}</p>}
      <p>Source rows: {state.group.source_rows.join(", ")}. Linked transaction records: {state.group.transaction_ids.length}.</p>
      <p>Inspecting this evidence is read-only. Only explicit re-evaluation below can update its derived interpretation.</p>
      <PayPalReprocessingControls group={state.group} />
      {state.group.status === "resolved" && state.group.kind === "purchase" && <GroupPurchases groupId={state.group.id} />}
      <section aria-label="PayPal funding match evidence" className="min-w-0 space-y-2 border-y py-3">
        <h3 className="font-medium">Funding match: {state.group.funding_status}</h3>
        <p>Matched bank transaction IDs: {state.group.matched_transaction_ids.length
          ? state.group.matched_transaction_ids.join(", ") : "None"}</p>
        {state.group.funding.length === 0
          ? <p>No funding events are linked to this group.</p>
          : <ul className="space-y-2">
            {state.group.funding.map(event => <li key={event.event_key} className="min-w-0 rounded border p-3">
              <p className="break-words">PayPal funding event · {event.date} · {event.amount_cents === null ? "Amount unavailable" : `${formatCadCents(event.amount_cents)} CAD`}</p>
              <p>Settlement eligible: {event.settlement_eligible ? "Yes" : "No"} · Match status: {event.status}</p>
              {event.status === "matched" && <p className="break-words">
                Bank transaction {event.matched_transaction_id}: {event.matched_account} · {event.matched_date} · {event.matched_amount_cents === null ? "Amount unavailable" : `${formatCadCents(event.matched_amount_cents)} CAD`} · {event.day_distance} days apart
              </p>}
              {event.status !== "matched" && <p>No bank-side transaction is currently matched to this event.</p>}
            </li>)}
          </ul>}
      </section>
      <ScrollRegion label="Retained PayPal source rows" reserve={100}>
        <ul className="divide-y rounded border">
          {state.group.rows.map((row, rowIndex) => <li key={`${row.import_id}-${row.source_row}-${rowIndex}`} className="space-y-2 p-3">
            <strong>Import {row.import_id} · source row {row.source_row}</strong>
            <dl className="grid min-w-0 gap-2 sm:grid-cols-2">
              {row.headers.map((header, index) => <div key={`${row.source_row}-${index}`} className="min-w-0">
                <dt className="font-medium break-words">{header}</dt>
                <dd className="break-words">{row.values[index]}</dd>
              </div>)}
            </dl>
          </li>)}
        </ul>
      </ScrollRegion>
    </>}
  </section>
}
