import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react"
import { TransactionsSessionStore } from "./session-store"
import { AllocationsSessionStore } from "./allocations-store"

const Context = createContext<TransactionsSessionStore | null>(null)
const AllocationsContext = createContext<AllocationsSessionStore | null>(null)

export function TransactionsSessionProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new TransactionsSessionStore())
  const [allocations] = useState(() => new AllocationsSessionStore())
  return <Context.Provider value={store}><AllocationsContext.Provider value={allocations}>{children}</AllocationsContext.Provider></Context.Provider>
}
export function useAllocationsSession() {
  const store = useContext(AllocationsContext)
  if (!store) throw new Error("Allocations requires its transaction session provider.")
  return { store, state: useSyncExternalStore(store.subscribe, store.getSnapshot) }
}

export function useTransactionsSession() {
  const store = useContext(Context)
  if (!store) throw new Error("TransactionsScreen requires TransactionsSessionProvider above the route.")
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  return { store, state }
}
