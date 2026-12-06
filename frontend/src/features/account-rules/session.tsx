import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react"
import { AccountRulesStore } from "./session-store"

const Context = createContext<AccountRulesStore | null>(null)
export function AccountRulesSessionProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new AccountRulesStore())
  return <Context.Provider value={store}>{children}</Context.Provider>
}
export function useAccountRules() {
  const store = useContext(Context)
  if (!store) throw new Error("Account rules require AccountRulesSessionProvider above the route.")
  return { store, state: useSyncExternalStore(store.subscribe, store.getSnapshot) }
}
