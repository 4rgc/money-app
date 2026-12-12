import { useSyncExternalStore } from "react"
import { createInboxClient, type InboxQuestion } from "../../lib/api/inbox.ts"
import { newIds } from "./model.ts"

type State = {
  questions: InboxQuestion[]
  count: number | null
  later: ReadonlySet<string>
  fresh: ReadonlySet<string>
  loading: boolean
  error: string
}

const client = createInboxClient()
let state: State = { questions: [], count: null, later: new Set(), fresh: new Set(), loading: false, error: "" }
let known: ReadonlySet<string> | null = null
const listeners = new Set<() => void>()
const set = (next: Partial<State>) => { state = { ...state, ...next }; listeners.forEach(l => l()) }

/** Reads the open questions. A visit re-sorts and marks New; a plain refresh only updates the count. */
let latest = 0
let visiting = 0
export async function refreshInbox(visit = false) {
  if (!visit && visiting > 0) return
  const mine = ++latest
  if (visit) { visiting += 1; set({ loading: true, error: "" }) }
  const result = await client.inbox().finally(() => { if (visit) visiting -= 1 })
  if (mine !== latest) return
  if (result.status !== "ok") {
    set({ loading: false, ...(visit ? { error: "The inbox could not be read. Retry to check current questions." } : {}) })
    return
  }
  const { questions, count } = result.value
  const ids = new Set(questions.map(q => q.id))
  const later = new Set([...state.later].filter(id => ids.has(id)))
  if (!visit) return set({ count, loading: false })
  set({ questions, count, later, fresh: newIds(questions, known), loading: false })
  known = ids
}

export function postpone(id: string) { set({ later: new Set(state.later).add(id) }) }

export const inboxState = () => state

export function useInbox() {
  return useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb) } }, inboxState)
}
