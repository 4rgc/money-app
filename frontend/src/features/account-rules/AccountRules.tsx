import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import type { Account } from "../../lib/api/accounts"
import { useAccountRules } from "./session"
import { describeRule, period, roundingLabels } from "./model"
import { buttonClass, fieldClass, regionFocus } from "./styles"
import { RuleForm } from "./RuleForm"
import { ExpectedChargeCheck } from "./ExpectedChargeCheck"
import { RateStatusPanel } from "./RateStatusPanel"

export function AccountRules({ accounts, listState, suggestedAccountId }: {
  accounts: Account[]; listState: "idle" | "loading" | "ready" | "error"; suggestedAccountId: number | null
}) {
  const { store, state } = useAccountRules()
  const { accountId, read, load, drafts, save, conflict, error, notice } = state
  const root = useRef<HTMLElement>(null)
  const [focusRequest, setFocusRequest] = useState<string | null>(null)
  const regular = accounts.filter(account => account.account_type === "regular")
  const draft = accountId === null ? undefined : drafts[accountId]
  const locked = save !== null
  useEffect(() => { void store.loadRates() }, [store])
  useEffect(() => {
    const snapshot = store.getSnapshot()
    if (snapshot.accountId === null && suggestedAccountId !== null && regular.some(account => account.id === suggestedAccountId))
      void store.selectAccount(suggestedAccountId)
  }, [store, suggestedAccountId, regular])
  useLayoutEffect(() => {
    if (!focusRequest) return
    const element = root.current?.querySelector<HTMLElement>(`[data-focus="${focusRequest}"]`)
    if (element && document.hasFocus()) { element.focus(); setFocusRequest(null) }
    else if (!element) setFocusRequest(null)
  }, [focusRequest, state])
  const latest = read?.rules ?? []
  const older = read?.history?.filter(entry => !latest.some(rule => rule.rule_id === entry.rule_id && rule.revision === entry.revision)) ?? []
  return <section ref={root} aria-labelledby="account-rules-heading" className="min-w-0 space-y-4 border-t pt-6">
    <h2 id="account-rules-heading" className="text-lg font-semibold">Foreign-currency charges</h2>
    <p className="text-muted-foreground">When a card or bank account bills a purchase made in another currency, save how it converts. The app uses this to work out the charge it should find on your statement.</p>
    <div className="min-w-0 space-y-2">
      <Label htmlFor="rules-account">Account for this rule</Label>
      <select id="rules-account" className={fieldClass} disabled={locked} value={accountId ?? ""}
        onChange={event => void store.selectAccount(event.target.value ? Number(event.target.value) : null)}>
        <option value="">Select an account</option>
        {regular.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
      </select>
      <p className="text-sm text-muted-foreground">Bank and card accounts only. A PayPal account has no rule because PayPal conversions are read from its own CSV.</p>
      {listState === "ready" && !regular.length && <p>No bank or card accounts yet. Create one above, then come back to add its rule.</p>}
    </div>
    {error && <p role="alert" className="break-words text-destructive">{error}</p>}
    <div role="status" data-focus="feedback" tabIndex={-1} className={`break-words ${regionFocus}`}>{notice}</div>
    {accountId !== null && load === "loading" && !read && <p role="status">Loading saved rules…</p>}
    {accountId !== null && load === "error" && !read && <Button variant="outline" className={buttonClass} onClick={() => void store.loadRules()}>Try loading saved rules again</Button>}
    {read && <>
      <div className="space-y-3">
        <h3 className="font-semibold">Saved rules for {read.account_name}</h3>
        {!latest.length && <p>{read.account_name} has no conversion rule yet. Until you save one, purchases in other currencies cannot be compared with its charges.</p>}
        <ul className="space-y-3">
          {latest.map(rule => <li key={rule.rule_id} className="min-w-0 space-y-2 rounded border p-3">
            <p className="break-words"><strong>{period(rule)}</strong> · revision {rule.revision} · bills in {rule.billing_currency} · fee {rule.fee_percent}% · {roundingLabels[rule.rounding].split(" (")[0].toLowerCase()}</p>
            <p className="break-words text-sm text-muted-foreground">{describeRule(read.account_name, rule)}</p>
            <Button variant="outline" className={buttonClass} disabled={locked || !!draft}
              aria-label={`Edit the ${period(rule)} rule for ${read.account_name}`}
              onClick={() => { store.startEdit(rule.rule_id); setFocusRequest("field") }}>Edit rule</Button>
          </li>)}
        </ul>
        {older.length > 0 && <details className="min-w-0">
          <summary className="min-h-11 cursor-pointer py-2">Earlier versions ({older.length})</summary>
          <ul className="space-y-1 text-sm">
            {older.map(rule => <li key={`${rule.rule_id}-${rule.revision}`} className="break-words">
              Revision {rule.revision}: {period(rule)}, bills in {rule.billing_currency}, fee {rule.fee_percent}%, {rule.enabled ? "turned on" : "turned off"}
            </li>)}
          </ul>
        </details>}
        {!draft && <Button data-focus="add" className="min-h-11" disabled={locked}
          onClick={() => { store.startNew(); setFocusRequest("field") }}>Add a rule</Button>}
      </div>
      {conflict && <div role="alert" data-focus="conflict" tabIndex={-1} className={`min-w-0 space-y-3 rounded border border-destructive p-4 ${regionFocus}`}>
        {conflict.kind === "stale" && <>
          <p className="font-medium">This rule was saved again after you started editing.</p>
          <p className="break-words">It is now revision {conflict.saved.revision}: {period(conflict.saved)}, bills in {conflict.saved.billing_currency}, fee {conflict.saved.fee_percent}%, {roundingLabels[conflict.saved.rounding].split(" (")[0].toLowerCase()}, {conflict.saved.enabled ? "turned on" : "turned off"}. Your edits below were based on an older revision.</p>
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11" onClick={() => { store.keepEditsOnSaved(); setFocusRequest("field") }}>Apply my edits to revision {conflict.saved.revision}</Button>
            <Button variant="outline" className={buttonClass} onClick={() => { store.useSavedInstead(); setFocusRequest("field") }}>Use revision {conflict.saved.revision} instead</Button>
          </div>
        </>}
        {conflict.kind === "overlap" && <p className="break-words">Another turned-on rule for {read.account_name} already covers {period(conflict.other)}. Change the dates below. To keep these dates, discard these edits and give that rule a last day, or turn it off, first.</p>}
        {conflict.kind === "unknown" && <>
          <p>The saved rules changed while you were saving. They were reloaded and nothing from this attempt was kept. Check the dates and save again.</p>
          <Button variant="outline" className={buttonClass} onClick={() => void store.loadRules()}>Reload saved rules</Button>
        </>}
      </div>}
      {save && (save.phase === "uncertain" || save.phase === "checking" || save.phase === "absent") && <div className="min-w-0 space-y-3 rounded border border-destructive p-4">
        <p className="font-medium">Save not confirmed</p>
        <p>The app did not hear back about the {period(save.payload)} rule for {save.accountName}. The form is locked so the same rule is never saved twice.</p>
        {save.phase !== "absent" && <Button variant="outline" className={buttonClass} disabled={save.phase === "checking"}
          onClick={() => void store.checkSave().then(() => setFocusRequest("feedback"))}>{save.phase === "checking" ? "Checking…" : "Check whether the rule was saved"}</Button>}
        {save.phase === "absent" && <Button className="min-h-11" onClick={() => void store.retrySave().then(() => setFocusRequest("feedback"))}>Save the same rule again</Button>}
      </div>}
      <RuleForm onFocus={setFocusRequest} />
      <ExpectedChargeCheck />
    </>}
    <RateStatusPanel />
  </section>
}
