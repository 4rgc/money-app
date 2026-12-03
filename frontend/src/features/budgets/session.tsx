import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react"
import { BudgetsSessionStore } from "./session-store"
import { GroupsSessionStore } from "./groups-store"

const Context = createContext<BudgetsSessionStore | null>(null)
const GroupsContext = createContext<GroupsSessionStore | null>(null)
export function BudgetsSessionProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new BudgetsSessionStore())
  const [groups] = useState(() => new GroupsSessionStore())
  return <Context.Provider value={store}><GroupsContext.Provider value={groups}>{children}</GroupsContext.Provider></Context.Provider>
}
export function useGroupsSession() {
  const store = useContext(GroupsContext)
  if (!store) throw new Error("Irregular group plans requires its session provider.")
  return { store, state: useSyncExternalStore(store.subscribe, store.getSnapshot) }
}
export function useBudgetsSession() {
  const store = useContext(Context)
  if (!store) throw new Error("Budgets requires its session provider.")
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  return { store, state, entry: store.entry(state.month) }
}
