import { createApiTransport } from "./transport.ts"
import { ContractError } from "./contract.ts"
import { operationId } from "./accounts.ts"
import { backupToken, parseBackup, parseRestorePreview, parseRestoreStatus } from "./backup.ts"

export function createBackupClient(options: { fetcher?: typeof fetch; timeoutMs?: number } = {}) {
  const transport = createApiTransport({ fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? 60000 })
  return {
    createBackup: () => transport.post("/api/backups", parseBackup, {}),
    previewRestore: (package_base64: string) => transport.post("/api/restore/preview", parseRestorePreview, { package_base64 }),
    restore: (preview_token: string, operation_id: string) => {
      backupToken(preview_token); operationId(operation_id)
      return transport.post("/api/restore", value => {
        const result = parseRestoreStatus(value)
        if (!result.receipt || result.receipt.operation_id !== operation_id) throw new ContractError()
        return result
      }, { preview_token, operation_id, confirm: true })
    },
    restoreStatus: (operation_id: string) => {
      operationId(operation_id)
      return transport.get(`/api/restore/status?operation_id=${operation_id}`, value => {
        const result = parseRestoreStatus(value)
        if (result.receipt && result.receipt.operation_id !== operation_id) throw new ContractError()
        return result
      })
    },
  }
}
