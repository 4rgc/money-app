import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react"
import { RecurringSessionStore } from "./session-store"
const Context = createContext<RecurringSessionStore | null>(null)
export function RecurringSessionProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new RecurringSessionStore())
  return <Context.Provider value={store}>{children}</Context.Provider>
}
export function useRecurringSession() {
  const store = useContext(Context)
  if (!store) throw new Error("Recurring payments requires its session provider.")
  return { store, state: useSyncExternalStore(store.subscribe, store.getSnapshot) }
}
