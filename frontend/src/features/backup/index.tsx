import { useRef } from "react"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useBackupSession } from "./session"
export function BackupScreen() {
  const { store, state } = useBackupSession(), fileInput = useRef<HTMLInputElement>(null)
  return <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-6 [&_button]:h-auto [&_button]:max-w-full [&_button]:min-h-11 [&_button]:whitespace-normal [&_input]:min-h-11">
    <p>Back up or replace this local ledger. Backups contain unencrypted financial records; keep downloads in a private location outside git.</p>
    <section className="space-y-3" aria-labelledby="backup-create-title"><h2 id="backup-create-title" className="text-lg font-semibold">Create a verified backup</h2>
      <p className="text-sm text-muted-foreground">Includes the main ledger, retained source evidence and its decisions/plans. The optional merchant-label workspace and prepared CSV are separate and are not included. Back up and restore that workspace together with its unchanged prepared CSV. The rebuildable public merchant index is not included.</p>
      <Button disabled={state.creating || !!state.operation} onClick={() => void store.createBackup()}>Create backup</Button>
      {state.backup && <div className="space-y-2"><p>Schema {state.backup.manifest.schema_version} · created {state.backup.manifest.created_at}</p>
        <a className="inline-flex min-h-11 items-center underline" href={`/api/backups/download?token=${state.backup.download_token}`} download="money-backup.money-backup">Download verified backup</a>
        <p className="text-sm text-muted-foreground">Download expires after 15 minutes. Downloading does not prove the file is safely stored; keep the downloaded package private.</p></div>}
    </section>
    <p role="status">{state.message}</p>
    <section className="space-y-4 border-t pt-4" aria-labelledby="restore-title"><h2 id="restore-title" className="text-lg font-semibold">Restore a backup</h2>
      <p>This replaces the current workspace. First choose an app backup for validation; this step does not activate it. Maximum package size: 64 MiB.</p>
      <Field><FieldLabel htmlFor="restore-file">Local backup package</FieldLabel><Input ref={fileInput} id="restore-file" type="file" accept=".money-backup"
        disabled={!!state.operation} onChange={event => void store.chooseFile(event.target.files?.[0] ?? null)} /></Field>
      {state.reading && <p role="status">Validating backup in local staging…</p>}
      {state.preview && <div className="space-y-4 rounded-lg border p-4">
        <h3 className="font-semibold">Validated restore preview</h3>
        <p>{state.fileName} · schema {state.preview.manifest.schema_version} · created {state.preview.manifest.created_at}</p>
        {state.preview.migration_required && <p>The staging copy was upgraded to schema {state.preview.target_schema_version}; current data was not migrated by previewing this file.</p>}
        <details><summary className="min-h-11 py-3">Verified record counts and checksum</summary><dl className="space-y-1">
          {Object.entries(state.preview.manifest.table_counts).map(([table, count]) => <div className="flex flex-wrap justify-between gap-3" key={table}><dt className="break-all">{table}</dt><dd>{count}</dd></div>)}</dl>
          <p className="mt-3 break-all text-xs">SHA-256: {state.preview.manifest.sha256}</p></details>
        <p className="text-sm">{state.preview.ownership_notice}</p>
        <p>A verified recovery copy of the current workspace is required before replacement. A successful restore reloads the app and discards all unsaved in-memory drafts.</p>
        <label className="flex min-h-11 cursor-pointer items-start gap-3"><input type="checkbox" className="mt-1" checked={state.confirmed} onChange={event => store.setConfirmed(event.target.checked)} />
          <span>I understand this replaces the current ledger and discards unsaved drafts after verification.</span></label>
        <div className="flex flex-wrap gap-3"><Button variant="destructive" disabled={!state.confirmed || !!state.operation} onClick={() => void store.restore()}>Replace workspace with this backup</Button>
          <Button variant="outline" onClick={() => { store.cancelPreview(); if (fileInput.current) fileInput.current.value = "" }}>Cancel restore</Button></div>
      </div>}
    </section>
  </div>
}
