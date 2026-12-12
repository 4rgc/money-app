import { useSyncExternalStore } from "react"
import { createInboxClient, type InboxQuestion } from "@/lib/api/inbox"
import { newIds } from "./model"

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
export async function refreshInbox(visit = false) {
  set({ loading: true, error: "" })
  const result = await client.inbox()
  if (result.status !== "ok") {
    set({ loading: false, error: "The inbox could not be read. Retry to check current questions." })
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

export function useInbox() {
  return useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb) } }, () => state)
}
