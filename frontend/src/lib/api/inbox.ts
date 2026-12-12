import { array, integer, object, positiveId, stringId, text, ContractError } from "./contract.ts"
import { createApiTransport } from "./transport.ts"

type Shared = {
  id: string
  title: string
  account: string
  date: string
  settles_count: number
  settles_cents: number
}
export type CategoryQuestion = Shared & {
  kind: "category"
  amount_cents: number
  description: string
  details: string
  evidence: string
  transaction_ids: number[]
}
export type PayPalRow = { date: string; type: string; name: string; amount: string; currency: string; status: string }
export type UnreadableQuestion = Shared & { kind: "unreadable"; reason: string; rows: PayPalRow[] }
export type InboxQuestion = CategoryQuestion | UnreadableQuestion

export function parseInbox(value: unknown) {
  const body = object(value)
  const questions = array(body.questions, (item): InboxQuestion => {
    const q = object(item)
    const shared = {
      id: stringId(q.id), title: text(q.title), account: text(q.account), date: text(q.date),
      settles_count: positiveId(q.settles_count), settles_cents: integer(q.settles_cents),
    }
    if (q.kind === "unreadable") return { ...shared, kind: "unreadable", reason: text(q.reason), rows: array(q.rows, raw => {
      const row = object(raw)
      return { date: text(row.date), type: text(row.type), name: text(row.name),
        amount: text(row.amount), currency: text(row.currency), status: text(row.status) }
    }) }
    if (q.kind !== "category") throw new ContractError()
    return { ...shared, kind: "category", amount_cents: integer(q.amount_cents), description: text(q.description),
      details: text(q.details), evidence: text(q.evidence), transaction_ids: array(q.transaction_ids, positiveId) }
  })
  if (integer(body.count) !== questions.length || new Set(questions.map(q => q.id)).size !== questions.length)
    throw new ContractError()
  return { questions, count: questions.length }
}

export function createInboxClient(options: { fetcher?: typeof fetch; timeoutMs?: number } = {}) {
  const transport = createApiTransport({ fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? 15000 })
  return { inbox: () => transport.get("/api/inbox", parseInbox) }
}
