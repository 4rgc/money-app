import { array, integer, object, positiveId, stringId, text, ContractError } from "./contract.ts"
import { createApiTransport } from "./transport.ts"

export type InboxQuestion = {
  id: string
  kind: "category"
  title: string
  account: string
  date: string
  amount_cents: number
  description: string
  details: string
  evidence: string
  settles_count: number
  settles_cents: number
  transaction_ids: number[]
}

export function parseInbox(value: unknown) {
  const body = object(value)
  const questions = array(body.questions, (item): InboxQuestion => {
    const q = object(item)
    if (q.kind !== "category") throw new ContractError()
    return {
      id: stringId(q.id), kind: "category", title: text(q.title), account: text(q.account),
      date: text(q.date), amount_cents: integer(q.amount_cents), description: text(q.description),
      details: text(q.details), evidence: text(q.evidence), settles_count: positiveId(q.settles_count),
      settles_cents: integer(q.settles_cents), transaction_ids: array(q.transaction_ids, positiveId),
    }
  })
  if (integer(body.count) !== questions.length || new Set(questions.map(q => q.id)).size !== questions.length)
    throw new ContractError()
  return { questions, count: questions.length }
}

export function createInboxClient(options: { fetcher?: typeof fetch; timeoutMs?: number } = {}) {
  const transport = createApiTransport({ fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? 15000 })
  return { inbox: () => transport.get("/api/inbox", parseInbox) }
}
