import { useEffect } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { formatCadCents } from "@/lib/money/cad"
import { arrange, impactText } from "./model"
import { postpone, refreshInbox, useInbox } from "./store"

export function InboxScreen() {
  const state = useInbox()
  useEffect(() => { void refreshInbox(true) }, [])
  const questions = arrange(state.questions, state.later)
  return <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-4">
    <p className="text-sm text-muted-foreground">Everything that needs your answer, biggest impact first. This list is read-only: nothing is saved from here yet.</p>
    <p role="status" className="text-sm">{state.loading ? "Loading questions…" : state.count === null ? "" :
      state.count === 0 ? "Nothing needs your answer." : `${state.count} question${state.count === 1 ? "" : "s"} open.`}</p>
    {state.error && <Alert variant="destructive"><AlertTitle>Inbox unavailable</AlertTitle>
      <AlertDescription className="space-y-3"><p>{state.error}</p>
        <Button variant="outline" className="min-h-11" onClick={() => void refreshInbox(true)}>Retry</Button></AlertDescription></Alert>}
    <ul className="flex flex-col gap-3">{questions.map(q => <li key={q.id}>
      <article className="space-y-2 rounded-lg border p-4" aria-labelledby={`q-${encodeURIComponent(q.id)}`}>
        <h2 id={`q-${encodeURIComponent(q.id)}`} className="break-words text-base font-semibold">{q.title}{state.fresh.has(q.id) && <Badge className="ms-2 align-middle">New</Badge>}</h2>
        {q.kind === "category" ? <>
          <p className="text-sm text-muted-foreground">{q.account} · {q.date} · {formatCadCents(q.amount_cents)}</p>
          <p className="break-words text-sm">{q.description}{q.details && <span className="block text-muted-foreground">{q.details}</span>}</p>
          <p className="text-sm">{q.evidence}</p>
        </> : <>
          <p className="text-sm text-muted-foreground">{q.account} · {q.date}</p>
          <ul className="space-y-1 text-sm">{q.rows.map((row, index) => <li key={index} className="break-words">
            {row.date} · {row.type} · {row.name} · {row.amount} {row.currency} · {row.status}</li>)}</ul>
          <details className="text-sm"><summary className="min-h-11 cursor-pointer py-2">Why can't the app read this?</summary>
            <p className="break-words">{q.reason}</p></details>
        </>}
        <p className="text-sm font-medium">{impactText(q, formatCadCents)}</p>
        <Button variant="outline" className="min-h-11" onClick={() => postpone(q.id)}
          disabled={state.later.has(q.id)}>{state.later.has(q.id) ? "Postponed" : "Later"}</Button>
      </article></li>)}</ul>
  </div>
}
