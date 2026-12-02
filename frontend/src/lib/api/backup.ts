import { bool, ContractError, nullable, object, oneOf, positiveId, record, text } from "./contract.ts"
import { nonnegative, opaque } from "./dashboard.ts"
import { operationId } from "./accounts.ts"
export const maxBackupBytes = 64 * 1024 * 1024
export function backupToken(value: unknown) {
  const result = text(value)
  if (!/^[a-f0-9]{64}$/.test(result)) throw new ContractError()
  return result
}
export function parseManifest(value: unknown) {
  const item = object(value)
  if (item.format_version !== 1) throw new ContractError()
  return { format_version: 1, schema_version: positiveId(item.schema_version), sha256: backupToken(item.sha256),
    size_bytes: positiveId(item.size_bytes), created_at: text(item.created_at), table_counts: record(item.table_counts, nonnegative) }
}
export function parseBackup(value: unknown) {
  const item = object(value)
  return { manifest: parseManifest(item.manifest), download_token: backupToken(item.download_token),
    filename: text(item.filename), max_package_bytes: positiveId(item.max_package_bytes) }
}
export function parseRestorePreview(value: unknown) {
  const item = object(value)
  return { preview_token: backupToken(item.preview_token), manifest: parseManifest(item.manifest),
    target_schema_version: positiveId(item.target_schema_version), migration_required: bool(item.migration_required),
    max_package_bytes: positiveId(item.max_package_bytes), ownership_notice: text(item.ownership_notice) }
}
export function parseRestoreStatus(value: unknown) {
  const item = object(value)
  const status = oneOf(item.status, ["saved", "absent", "pending", "uncertain", "refused"] as const)
  if (status === "absent") {
    if (item.receipt !== null) throw new ContractError()
    return { status, receipt: null }
  }
  const receipt = object(item.receipt)
  return { status, receipt: { operation_id: operationId(receipt.operation_id),
    workspace_id: nullable(receipt.workspace_id, opaque), manifest: parseManifest(receipt.manifest),
    recovery_backup_available: bool(receipt.recovery_backup_available) } }
}
export type RestorePreview = ReturnType<typeof parseRestorePreview>
export type RestoreStatus = ReturnType<typeof parseRestoreStatus>
