import { createBackupClient } from "../../lib/api/backup-client.ts"
import { canonicalPayload } from "../../lib/api/planning.ts"
import { maxBackupBytes, type RestorePreview, type RestoreStatus } from "../../lib/api/backup.ts"

type Backup = Awaited<ReturnType<ReturnType<typeof createBackupClient>["createBackup"]>>
type Operation = { id: string; preview: RestorePreview; status: "pending" | "uncertain" }
type State = { backup: Extract<Backup, { status: "ok" }>["value"] | null; creating: boolean
  preview: RestorePreview | null; reading: boolean; fileName: string; message: string
  confirmed: boolean; operation: Operation | null; checking: boolean }
export class BackupSessionStore {
  private state: State = { backup: null, creating: false, preview: null, reading: false, fileName: "",
    message: "", confirmed: false, operation: null, checking: false }
  private listeners = new Set<() => void>()
  private generation = 0
  private api: ReturnType<typeof createBackupClient>
  private reload: () => void
  constructor(api = createBackupClient(), reload = () => {
    window.dispatchEvent(new Event("restore-verified"))
    window.location.reload()
  }) { this.api = api; this.reload = reload }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private patch(update: Partial<State>) { this.state = { ...this.state, ...update }; this.listeners.forEach(listener => listener()) }
  createBackup = async () => {
    if (this.state.creating || this.state.operation) return
    this.patch({ creating: true, message: "Creating and verifying a local backup…", backup: null })
    const result = await this.api.createBackup()
    this.patch({ creating: false, backup: result.status === "ok" ? result.value : null,
      message: result.status === "ok" ? "Verified backup ready for local download." : "Backup creation was not verified. You may explicitly create another backup; no ledger data was changed." })
  }
  chooseFile = async (file: File | null) => {
    if (this.state.operation) return
    const generation = ++this.generation
    this.patch({ preview: null, confirmed: false, reading: false, fileName: file?.name ?? "", message: "" })
    if (!file) return
    if (!file.size || file.size > maxBackupBytes) { this.patch({ message: "Choose a nonempty app backup no larger than 64 MiB." }); return }
    this.patch({ reading: true, message: "Uploading to the local service for validation only…" })
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result.split(",")[1] ?? "") : reject(new Error("Invalid file"))
        reader.onerror = () => reject(new Error("Read failed"))
        reader.readAsDataURL(file)
      })
      if (generation !== this.generation) return
      const result = await this.api.previewRestore(data)
      if (generation !== this.generation) return
      this.patch({ reading: false, preview: result.status === "ok" ? result.value : null,
        message: result.status === "ok" ? "Backup validated in staging. The current workspace has not been replaced." : "Backup validation failed or was unavailable. Current data was not replaced. Choose a valid compatible app backup." })
    } catch { if (generation === this.generation) this.patch({ reading: false, message: "The file could not be read. Current data was not changed." }) }
  }
  setConfirmed = (confirmed: boolean) => { if (!this.state.operation) this.patch({ confirmed }) }
  cancelPreview = () => {
    if (this.state.operation) return
    this.generation++
    this.patch({ preview: null, reading: false, fileName: "", confirmed: false, message: "Restore canceled. Current data is unchanged." })
  }
  private settle(operation: Operation, result: RestoreStatus): boolean {
    if (result.status === "absent") {
      this.patch({ operation: null, checking: false, preview: null, confirmed: false,
        message: "This restore operation was not started. Upload and preview again before any explicit retry." })
      return true
    }
    const receipt = result.receipt
    if (!receipt || receipt.operation_id !== operation.id ||
        canonicalPayload(receipt.manifest) !== canonicalPayload(operation.preview.manifest)) return false
    if (result.status === "saved" && receipt.workspace_id && receipt.recovery_backup_available) {
      this.patch({ message: "Restore verified. Reloading to discard pre-restore session snapshots…" })
      this.reload()
      return true
    }
    if (result.status === "refused") {
      this.patch({ operation: null, checking: false, preview: null, confirmed: false,
        message: "The server refused activation before replacement. Current data remains intact. Review server ownership and upload again before retrying." })
      return true
    }
    return false
  }
  restore = async () => {
    const preview = this.state.preview
    if (!preview || !this.state.confirmed || this.state.operation || this.state.reading) return
    const operation: Operation = { id: crypto.randomUUID().replaceAll("-", ""), preview, status: "pending" }
    this.patch({ operation, message: "Restoring. The server must verify a recovery copy and reopen the replacement before success." })
    try {
      const result = await this.api.restore(preview.preview_token, operation.id)
      if (result.status === "ok" && this.settle(operation, result.value)) return
    } catch { /* Reconciliation, not another activation, establishes the result. */ }
    this.patch({ operation: { ...operation, status: "uncertain" }, message: "Restore outcome is unverified. All app actions remain paused. Check this exact restore operation; never submit it again." })
  }
  reconcile = async () => {
    const operation = this.state.operation
    if (!operation || operation.status !== "uncertain" || this.state.checking) return
    this.patch({ checking: true })
    try {
      const result = await this.api.restoreStatus(operation.id)
      if (result.status === "ok" && this.settle(operation, result.value)) return
    } catch { /* The global lock stays held when the owner cannot verify its receipt. */ }
    this.patch({ checking: false, message: "The owner has not verified completion or safe refusal. Keep this app open and check again. Do not replace files or restart an unrelated process." })
  }
}
