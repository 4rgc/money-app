import { useEffect, useState, type ReactNode } from "react"
import { createApiTransport } from "@/lib/api/transport"
import { bindWorkspaceIdentity } from "@/lib/api/workspace"
import { bool, object } from "@/lib/api/contract"
import { opaque } from "@/lib/api/dashboard"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { createBackupClient } from "@/lib/api/backup-client"

function readWorkspace() {
  return createApiTransport({ fetcher: fetch, timeoutMs: 15000 }).get("/api/workspace", value => {
    const item = object(value)
    return { id: opaque(item.workspace_id), frozen: bool(item.restore_frozen) }
  })
}
export function WorkspaceBoundary({ children }: { children: ReactNode }) {
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<{ ready: boolean; error: string; frozen: boolean }>({ ready: false, error: "", frozen: false })
  const [operation, setOperation] = useState("")
  const [checking, setChecking] = useState(false)
  const [recoveryMessage, setRecoveryMessage] = useState("")
  useEffect(() => {
    let active = true
    const load = async () => {
      const result = await readWorkspace()
      if (!active) return
      if (result.status === "ok") {
        try {
          bindWorkspaceIdentity(result.value.id)
          setState({ ready: true, error: "", frozen: result.value.frozen })
        } catch { setState({ ready: false, error: "The workspace changed. Reload this app before using saved data.", frozen: false }) }
      } else setState({ ready: false, error: "message" in result ? result.message :
        "Could not identify the local workspace. Retry before loading financial workflows.", frozen: false })
    }
    void load()
    return () => { active = false }
  }, [revision])
  const recover = async () => {
    if (!/^[a-f0-9]{32}$/.test(operation) || checking) return
    setChecking(true)
    const result = await createBackupClient().restoreStatus(operation)
    if (result.status === "ok" && ["saved", "refused"].includes(result.value.status)) {
      const current = await readWorkspace()
      if (current.status === "ok" && !current.value.frozen) { window.location.reload(); return }
    }
    setRecoveryMessage("The server still requires restore recovery. This operation is not verified as safely settled; no activation was replayed.")
    setChecking(false)
  }
  if (!state.ready || state.frozen) return <main className="mx-auto max-w-xl space-y-4 p-6">
    <h1 className="text-xl font-semibold">{state.frozen ? "Workspace restore needs recovery" : "Opening local workspace"}</h1>
    {state.error ? <><p role="alert">{state.error}</p><Button className="min-h-11" variant="outline" onClick={() => setRevision(value => value + 1)}>Retry workspace</Button></> :
      !state.frozen ? <p role="status">Checking workspace identity…</p> : <>
        <p>The owner has an unresolved restore. Other financial workflows are paused. Use the exact restore operation shown before the tab closed; do not activate another restore or replace database files.</p>
        <label htmlFor="workspace-recovery-operation">Restore operation ID</label>
        <Input id="workspace-recovery-operation" className="min-h-11" value={operation} onChange={event => setOperation(event.target.value)} autoComplete="off" />
        <Button className="min-h-11" disabled={checking || !/^[a-f0-9]{32}$/.test(operation)} onClick={() => void recover()}>Check owner restore status</Button>
        <p role="status">{recoveryMessage}</p>
        <p className="text-sm text-muted-foreground">If the owner cannot reopen and validate activation, keep both files intact and use its recovery instructions. This browser cannot stop unrelated terminal processes.</p>
      </>}
  </main>
  return children
}
