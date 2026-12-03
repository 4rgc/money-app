import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react"
import { ImportsSessionStore } from "./session-store"
import { AccountRulesSessionProvider } from "../account-rules/session"

const Context = createContext<ImportsSessionStore | null>(null)
export function ImportsSessionProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new ImportsSessionStore())
  return <Context.Provider value={store}><AccountRulesSessionProvider>{children}</AccountRulesSessionProvider></Context.Provider>
}
export function useImportsSession() {
  const store = useContext(Context)
  if (!store) throw new Error("ImportsScreen requires ImportsSessionProvider above the route.")
  return { store, state: useSyncExternalStore(store.subscribe, store.getSnapshot) }
}
