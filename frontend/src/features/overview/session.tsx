import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react"
import { OverviewSessionStore } from "./session-store"

const Context = createContext<OverviewSessionStore | null>(null)
export function OverviewSessionProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new OverviewSessionStore())
  return <Context.Provider value={store}>{children}</Context.Provider>
}
export function useOverviewSession() {
  const store = useContext(Context)
  if (!store) throw new Error("Overview requires its session provider.")
  return { store, state: useSyncExternalStore(store.subscribe, store.getSnapshot) }
}
