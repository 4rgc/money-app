import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Alert } from "@/components/ui/alert"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { formatCadCents } from "@/lib/money/cad"
import { validCoveredRange } from "../../lib/api/ledger.ts"
import { useImportsSession } from "./session"
import { PreviewRows } from "./PreviewRows"
import { AccountSetup } from "./AccountSetup"
import { useControlFocus } from "./use-control-focus"
import { AccountRules } from "../account-rules/AccountRules"
export { ImportsSessionProvider } from "./session"

const steps = ["File and account", "Mapping", "Preview", "Final check"]
const finalWarning = "Importing only selected rows still finalizes this exact file for this account. Exact replay is blocked, including omitted rows. To recover omitted rows, use a distinct export and review overlaps. There is no import undo."

export function ImportsScreen() {
  const { store, state } = useImportsSession()
  const { setup, step, preview, selected, busy, operation } = state
  const heading = useRef<HTMLHeadingElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const checkAccount = useRef<HTMLButtonElement>(null)
  const retryAccount = useRef<HTMLButtonElement>(null)
  const recoveryFocus = useControlFocus()
  const [accountRecovery, setAccountRecovery] = useState<{ action: "check" | "retry"; operation_id: string } | null>(null)
  const creationPhase = state.creation?.phase
  useLayoutEffect(() => {
    if (!accountRecovery || creationPhase === "pending" || creationPhase === "checking") return
    const active = document.activeElement === document.body ? null : document.activeElement
    if (recoveryFocus.current.takeSettled(active) && document.hasFocus()) {
      const account = root.current?.querySelector<HTMLSelectElement>("#import-account")
      const destination = creationPhase === "absent" ? retryAccount.current :
        creationPhase === "uncertain" ? checkAccount.current :
          account && !account.disabled ? account : heading.current
      if (destination && !("disabled" in destination && destination.disabled)) destination.focus()
    }
  }, [accountRecovery, creationPhase, recoveryFocus])
  const startAccountRecovery = (origin: HTMLElement, action: "check" | "retry") => {
    if (!state.creation) return
    if (document.activeElement === origin) recoveryFocus.current.begin(origin, "account")
    setAccountRecovery({ action, operation_id: state.creation.operation_id })
    if (action === "check") void store.recoverAccountCreation()
    else void store.retryAccountCreation()
  }
  const previousStep = useRef(step)
  useEffect(() => { void store.loadAccounts(); void store.loadRanges() }, [store])
  const covers = store.covers()
  useEffect(() => {
    if (previousStep.current !== step) heading.current?.focus()
    previousStep.current = step
  }, [step])
  const locked = !!operation || busy === "commit" || busy === "recovery"
  return <div ref={root} className="min-w-0 max-w-4xl space-y-6 wrap-anywhere">
    <p className="text-muted-foreground">Import UTF-8 CSV/TSV locally, up to 2 MB and 10,000 rows. Generic column mapping is not validated bank-specific support. PDF import is unavailable.</p>
    <ol aria-label="Import stages" className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-2">
      {steps.map((title, index) => <li key={title} aria-current={index === step ? "step" : undefined}
        className={`rounded border p-2 text-sm ${index === step ? "border-primary font-semibold" : "text-muted-foreground"}`}>{index + 1}. {title}</li>)}
    </ol>
    <div role="status" className="break-words">{state.notice}</div>
    {state.error && <Alert variant="destructive" className="break-words">{state.error}</Alert>}
    {state.accountError && <Alert variant="destructive" className="break-words">{state.accountError}</Alert>}
    <div role="status" className="break-words">{state.accountNotice}</div>
    {state.creation && <section aria-label="Account creation" className="space-y-3 rounded border p-4">
      <h2 className="font-semibold">Account creation</h2>
      <p className="break-words">Submitted name: {state.creation.name}</p>
      {(state.creation.phase === "pending" || state.creation.phase === "checking") &&
        <p role="status">{state.creation.phase === "pending" ? "Saving account…" : "Checking saved account creation…"}</p>}
      <p>The submitted name is frozen until this exact operation is resolved. Account creation is separate from importing transactions.</p>
      {(state.creation.phase === "uncertain" || state.creation.phase === "checking") &&
        <Button ref={checkAccount} variant="outline" className="min-h-11 whitespace-normal border-foreground/60 dark:border-foreground/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:outline-offset-2 focus-visible:ring-0"
          disabled={state.creation.phase === "checking"}
          onClick={event => startAccountRecovery(event.currentTarget, "check")}>Check saved account creation</Button>}
      {(state.creation.phase === "absent" || (state.creation.phase === "pending" &&
        accountRecovery?.action === "retry" && accountRecovery.operation_id === state.creation.operation_id)) &&
        <Button ref={retryAccount} variant="outline" className="min-h-11 whitespace-normal border-foreground/60 dark:border-foreground/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:outline-offset-2 focus-visible:ring-0"
          disabled={locked || state.creation.phase === "pending"}
          onClick={event => startAccountRecovery(event.currentTarget, "retry")}>Retry account creation</Button>}
    </section>}
    {locked && <p>Submitted setup is read-only until the import outcome is verified. Back is available for inspection only.</p>}
    {operation && <section aria-label="Unresolved import" className="space-y-3 rounded border p-4">
      <h2 className="font-semibold">Submitted import — verification required</h2>
      <p className="break-words">{operation.setup.filename} · {operation.setup.account} · {operation.selected.length} selected rows</p>
      <p>The submitted source, mapping and selection are frozen independently of any setup edits. No new import can be submitted until this outcome is checked.</p>
       <details><summary className="cursor-pointer">Submitted source and selection</summary>
          <p>Source rows: {operation.preview.adapter === "paypal"
            ? operation.selected.flatMap(index => operation.preview.adapter === "paypal" ? operation.preview.groups[index]?.source_rows ?? [] : []).join(", ")
            : operation.selected.map(index => operation.preview.adapter === "generic" ? operation.preview.rows[index]?.source_row : "").join(", ")}</p>
         <ScrollRegion label="Submitted import mapping" reserve={80}><pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(operation.setup.mapping, null, 2)}</pre></ScrollRegion>
         <ScrollRegion label="Submitted raw source" reserve={80}><pre className="whitespace-pre-wrap break-all text-xs">{operation.setup.source}</pre></ScrollRegion>
      </details>
        <Button className="min-h-11 whitespace-normal" disabled={!!busy} onClick={() => void store.recover()}>{operation.setup.adapter === "paypal" ? "Check PayPal import status" : "Check saved ledger"}</Button>
    </section>}
    <section className="space-y-4" aria-labelledby="import-stage">
      <h2 id="import-stage" ref={heading} tabIndex={-1} className="text-lg font-semibold outline-offset-4">{steps[step]}</h2>
    {step === 0 && <fieldset disabled={locked} className="min-w-0 space-y-4">
        <div className="space-y-2"><Label htmlFor="import-format">Import format</Label>
          <select id="import-format" className="min-h-11 w-full rounded border border-foreground/60 bg-background p-2 text-sm focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:outline-offset-2"
            disabled={locked || !!state.creation} value={setup.adapter} onChange={event => store.setAdapter(event.target.value as "generic" | "paypal")}>
            <option value="generic">Generic CSV/TSV</option><option value="paypal">PayPal activity CSV</option>
          </select>
          {setup.adapter === "paypal" && <p className="text-sm text-muted-foreground">PayPal CSV uses the versioned local interpretation. Purchases, refunds, funding and bookkeeping are separated before import. All source rows are retained, including unresolved groups.</p>}
        </div>
        <div className="space-y-2"><Label htmlFor="import-file">Statement file</Label>
          <Input id="import-file" type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" className="min-w-0"
            onChange={event => void store.setFile(event.target.files?.[0])} />
          <p className="break-all text-sm text-muted-foreground">{setup.filename ? `Current file: ${setup.filename}` : "Choose a local statement. No data leaves this app."}</p>
        </div>
        <AccountSetup locked={locked} />
        {busy === "file" && <p role="status">Reading UTF-8 file…</p>}
      </fieldset>}
      {step === 1 && <fieldset disabled={locked} className="min-w-0 space-y-4">
        <p>Enter exact header names, including case. The server validates the entire file; errors reject all rows. Correct the mapping or upload a corrected file — rows cannot be edited here.</p>
        {setup.adapter === "paypal" ? <div className="space-y-2">
          <p>PayPal CSV fields are interpreted by the selected adapter. This is not generic signed-row import.</p>
          <Label htmlFor="import-date-format">Date format</Label>
          <select id="import-date-format" className="min-h-11 w-full rounded border border-foreground/60 bg-background p-2 text-sm" value={setup.mapping.date_format}
            onChange={event => store.setMapping({ date_format: event.target.value })}>
            <option value="%Y-%m-%d">YYYY-MM-DD</option><option value="%m/%d/%Y">MM/DD/YYYY</option><option value="%d/%m/%Y">DD/MM/YYYY</option>
          </select>
        </div> : <>
        <div className="grid gap-4 sm:grid-cols-3">{(["date", "description", "amount"] as const).map(key =>
          <div key={key} className="min-w-0 space-y-2"><Label htmlFor={`import-${key}`}>{key === "date" ? "Date column" : key === "description" ? "Description column" : "Amount column"}</Label>
            <Input id={`import-${key}`} value={setup.mapping[key]} onChange={event => store.setMapping({ [key]: event.target.value })} /></div>)}</div>
        <div className="space-y-2"><Label htmlFor="import-date-format">Date format</Label>
          <select id="import-date-format" className="w-full rounded border bg-background p-2 text-sm" value={setup.mapping.date_format}
            onChange={event => store.setMapping({ date_format: event.target.value })}>
            <option value="%Y-%m-%d">YYYY-MM-DD</option><option value="%m/%d/%Y">MM/DD/YYYY</option><option value="%d/%m/%Y">DD/MM/YYYY</option>
          </select></div>
        <div className="space-y-2"><Label htmlFor="import-sign">Expense amounts in source</Label>
          <select id="import-sign" className="w-full rounded border bg-background p-2 text-sm" value={String(setup.mapping.expense_positive)}
            onChange={event => store.setMapping({ expense_positive: event.target.value === "true" })}>
            <option value="false">Negative amounts are expenses</option><option value="true">Positive amounts are expenses</option>
          </select></div>
        <div className="space-y-2"><Label htmlFor="import-institution">Institution identifier (optional)</Label>
          <Input id="import-institution" maxLength={100} value={setup.mapping.institution} onChange={event => store.setMapping({ institution: event.target.value })} /></div>
        </>}
      </fieldset>}
      {step >= 2 && preview && preview.adapter === "paypal" && <>
        <p className="break-words">{setup.filename} · {setup.account} · PayPal adapter {preview.adapter_version}</p>
        <p>Preview groups: {preview.counts.groups}. Source rows retained: {preview.counts.source_rows}.</p>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
          <div><dt>Purchases</dt><dd>{preview.counts.purchases}</dd></div>
          <div><dt>Refunds</dt><dd>{preview.counts.refunds}</dd></div>
          <div><dt>Funding movements</dt><dd>{preview.counts.funding}</dd></div>
          <div><dt>Bookkeeping</dt><dd>{preview.counts.bookkeeping}</dd></div>
          <div><dt>Unresolved groups</dt><dd>{preview.counts.unresolved}</dd></div>
        </dl>
        <p>Every group is selected as one atomic import. Individual rows and partial groups cannot be selected.</p>
        {preview.already_imported && <Alert>This file was already imported for this PayPal account. Exact replay is blocked.</Alert>}
        <ScrollRegion label="PayPal interpretation preview" reserve={120}>
          <ul className="divide-y rounded border">
            {preview.groups.map(group => <li key={group.id} className="min-w-0 space-y-2 p-3">
              <div className="flex flex-wrap justify-between gap-2">
                <strong>{group.date}{group.time ? ` · ${group.time} ${group.timezone}` : ""}</strong>
                <span>{group.kind}{group.amount_cents === null ? "" : ` · ${formatCadCents(group.amount_cents)} CAD`}</span>
              </div>
              <p className="break-words">{group.description || "No merchant description in this group"}</p>
              <p>{group.status === "unresolved" ? `Unresolved: ${group.reason ?? "Reason unavailable"}` : "Interpretation ready"}. Source rows: {group.source_rows.join(", ")}</p>
              <details><summary className="cursor-pointer">Original source cells</summary>
                {group.rows.map(row => <div key={row.source_row} className="mt-2 overflow-wrap-anywhere rounded border p-2">
                  <strong>Source row {row.source_row}</strong>
                  <dl className="grid grid-cols-1 gap-1 sm:grid-cols-2">{row.headers.map((header, index) => <div key={`${row.source_row}-${index}`}>
                    <dt className="font-medium">{header}</dt><dd className="break-words">{row.values[index]}</dd>
                  </div>)}</dl>
                </div>)}
              </details>
            </li>)}
          </ul>
        </ScrollRegion>
        {step === 3 && <Alert>All source rows in this preview will be committed together, including unresolved groups and bookkeeping. The finalized file cannot be replayed.</Alert>}
      </>}
      {step >= 2 && preview && preview.adapter !== "paypal" && <>
        <p className="break-words">{setup.filename} · {setup.account}</p>
         <details><summary className="cursor-pointer">Original file evidence</summary>
           <ScrollRegion label="Original raw file source" reserve={80}><pre className="whitespace-pre-wrap break-all text-xs">{setup.source}</pre></ScrollRegion>
        </details>
        {preview.already_imported && <Alert>This file was already imported for this account. Exact replay is blocked. {finalWarning}</Alert>}
        <p>{selected.length} selected · {preview.rows.length - selected.length} skipped · {preview.rows.length} source rows</p>
         {covers && step >= 2 && <fieldset disabled={locked || step === 3} className="space-y-2">
          <legend className="font-medium">This file covers</legend>
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="covers-from">From</Label>
            <Input id="covers-from" type="date" className="w-auto" value={covers.from} onChange={event => store.setCovers({ from: event.target.value })} />
            <Label htmlFor="covers-to">to</Label>
            <Input id="covers-to" type="date" className="w-auto" value={covers.to} onChange={event => store.setCovers({ to: event.target.value })} />
          </div>
          <p className="text-sm text-muted-foreground">Prefilled from the first and last row dates. Change it if the statement covers more days than its rows show.</p>
          {!validCoveredRange(covers) && <Alert variant="destructive">Enter both dates, with the first on or before the last.</Alert>}
        </fieldset>}
         {step === 2 && <>
          <p className="text-sm text-muted-foreground">Possible historical overlaps start unchecked; select only if they are real additional purchases. Identical purchases within this file remain distinct. Check normalized dates and signed CAD amounts.</p>
          <PreviewRows preview={preview} selected={selected} disabled={locked || preview.already_imported} toggle={index => store.toggle(index)} />
        </>}
        {step === 3 && <>
          <Alert>{finalWarning}</Alert>
          <p>Negative normalized amounts default to Expense, positive to Income; zero remains Unreviewed. Review transfers, investment trades and contributions in Transactions — they are not spending.</p>
          <details><summary className="cursor-pointer">Selected rows and mapping</summary>
             <ScrollRegion label="Selected import mapping" reserve={80}><pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(setup.mapping, null, 2)}</pre></ScrollRegion>
             <ScrollRegion label="Selected rows" reserve={80}><ul className="space-y-2">{selected.map(index => { const row = preview.rows[index]; return <li key={index} className="break-words">
               Source row {row.source_row}: {row.date} · {row.description} · {formatCadCents(row.amount_cents)} CAD
             </li> })}</ul></ScrollRegion>
          </details>
        </>}
      </>}
      {step >= 2 && !preview && !operation && !state.notice && <p>No valid preview. Go back to Mapping and preview the current setup.</p>}
      <div className="flex flex-wrap gap-2">
         {step > 0 && <Button variant="outline" className="min-h-11" onClick={() => store.back()}>Back</Button>}
         {step < 3 && <Button className="min-h-11" disabled={!!busy || locked || (step === 2 && (!preview || preview.already_imported || (!!covers && !validCoveredRange(covers))))}
           onClick={() => void store.continue()}>{busy === "preview" ? "Loading preview…" : "Continue"}</Button>}
          {step === 3 && preview && <Button className="min-h-11 whitespace-normal" disabled={!!busy || locked || preview.already_imported || !selected.length}
           onClick={() => void store.commit()}>{busy === "commit" ? "Importing…" : preview.adapter === "paypal" ? "Import all groups atomically" : "Import selected rows"}</Button>}
      </div>
    </section>
    <section aria-labelledby="covered-ranges" className="space-y-2">
      <h2 id="covered-ranges" className="text-lg font-semibold">Covered dates</h2>
      {state.rangesState === "error" && <Alert variant="destructive">Covered dates could not be loaded. <Button variant="outline" onClick={() => void store.loadRanges()}>Retry</Button></Alert>}
      {state.rangesState === "ready" && !state.ranges.length && <p className="text-sm text-muted-foreground">No imports yet.</p>}
      {state.ranges.length > 0 && <ul className="divide-y rounded border">{state.ranges.map(range => <li key={range.import_id} className="flex flex-wrap justify-between gap-2 p-2 text-sm">
        <span className="break-words">{range.account}</span>
        <span>{range.covered_from} to {range.covered_to}{range.inferred ? " (inferred)" : ""}</span>
      </li>)}</ul>}
    </section>
    {step === 0 && <AccountRules accounts={state.accounts} listState={state.accountList} suggestedAccountId={setup.adapter === "generic" ? setup.accountId : null} />}
  </div>
}
