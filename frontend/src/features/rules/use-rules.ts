import { useContext, useEffect, useSyncExternalStore } from "react"
import { RulesContext } from "./session-context"

export function useRules() {
  const session = useContext(RulesContext)
  if (!session) throw new Error("RulesSessionProvider is required.")
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot)
  useEffect(() => {
    // Re-entering the route refreshes snapshots, not drafts or uncertain writes.
    void session.load()
  }, [session])
  return { state, session, workspace: state.key ? state.workspaces[state.key] : undefined }
}
