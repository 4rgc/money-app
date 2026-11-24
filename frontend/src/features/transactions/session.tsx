import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react"
import { TransactionsSessionStore } from "./session-store"

const Context = createContext<TransactionsSessionStore | null>(null)

export function TransactionsSessionProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new TransactionsSessionStore())
  return <Context.Provider value={store}>{children}</Context.Provider>
}

export function useTransactionsSession() {
  const store = useContext(Context)
  if (!store) throw new Error("TransactionsScreen requires TransactionsSessionProvider above the route.")
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  return { store, state }
}
