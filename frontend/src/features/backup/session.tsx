import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { BackupSessionStore } from "./session-store"
import { Button } from "@/components/ui/button"
const Context = createContext<BackupSessionStore | null>(null)
export function BackupSessionProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new BackupSessionStore())
  return <Context.Provider value={store}><BackupMaintenanceGate>{children}</BackupMaintenanceGate></Context.Provider>
}
export function useBackupSession() {
  const store = useContext(Context)
  if (!store) throw new Error("Backup requires its app-lifetime provider.")
  return { store, state: useSyncExternalStore(store.subscribe, store.getSnapshot) }
}
function BackupMaintenanceGate({ children }: { children: ReactNode }) {
  const { store, state } = useBackupSession()
  const heading = useRef<HTMLHeadingElement>(null)
  const operationId = state.operation?.id
  useEffect(() => {
    if (!operationId) return
    heading.current?.focus()
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = "" }
    const verified = () => window.removeEventListener("beforeunload", beforeUnload)
    window.addEventListener("beforeunload", beforeUnload)
    window.addEventListener("restore-verified", verified)
    return () => {
      window.removeEventListener("beforeunload", beforeUnload)
      window.removeEventListener("restore-verified", verified)
    }
  }, [operationId])
  return <><div inert={state.operation ? true : undefined}>{children}</div>
    {state.operation && <div className="fixed inset-0 z-[100] grid overflow-y-auto bg-background/95 p-4" role="alertdialog" aria-modal="true" aria-labelledby="restore-maintenance-title" aria-describedby="restore-maintenance-description">
      <section className="m-auto w-full max-w-xl space-y-4 rounded-lg border bg-background p-6">
        <h2 ref={heading} tabIndex={-1} id="restore-maintenance-title" className="text-xl font-semibold">Workspace restore {state.operation.status === "pending" ? "in progress" : "needs verification"}</h2>
        <p id="restore-maintenance-description">{state.message}</p>
        <p className="break-all text-sm">Restore operation: {state.operation.id}</p>
        <p className="text-sm text-muted-foreground">Do not close or reload this tab while the outcome is unknown. The server controls activation and recovery; navigation and other actions are paused.</p>
        {state.operation.status === "uncertain" && <Button autoFocus className="min-h-11" disabled={state.checking} onClick={() => void store.reconcile()}>Check restore status</Button>}
      </section></div>}
  </>
}
