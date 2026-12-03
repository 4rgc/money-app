import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { currencies, roundings, type Currency, type Rounding } from "../../lib/api/conversion-rules"
import { useAccountRules } from "./session"
import { describeRule, draftProblem, period, roundingLabels } from "./model"
import { buttonClass, fieldClass, regionFocus } from "./styles"

export function RuleForm({ onFocus }: { onFocus: (target: string) => void }) {
  const { store, state } = useAccountRules()
  const { accountId, read, drafts, save, conflict, problemShown } = state
  const draft = accountId === null ? undefined : drafts[accountId]
  if (!draft || !read) return null
  const locked = save !== null
  const problem = draftProblem(draft)
  const target = draft.ruleId === null ? "New rule" : `Rule revision ${draft.baseRevision + 1}`
  const preview = problem ? null : describeRule(read.account_name, { ...draft, effective_to: draft.effective_to || null })
  const run = (action: () => Promise<void>, after: () => string) => void action().then(() => onFocus(after()))
  return <form aria-labelledby="rule-form-heading" className="min-w-0 space-y-4 rounded border border-foreground/60 p-4"
    onSubmit={event => { event.preventDefault(); run(() => store.save(), () => {
      const next = store.getSnapshot()
      return next.conflict ? "conflict" : next.problemShown && next.accountId !== null && next.drafts[next.accountId] ? "problem" : "feedback"
    }) }}>
    <h3 id="rule-form-heading" className="font-semibold">{target} for {read.account_name}</h3>
    <fieldset disabled={locked} className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
      <div className="min-w-0 space-y-2"><Label htmlFor="rule-from">First day</Label>
        <Input id="rule-from" data-focus="field" type="date" className="min-h-11" value={draft.effective_from}
          onChange={event => store.setField({ effective_from: event.target.value })} />
        <p className="text-sm text-muted-foreground">The first purchase date this rule covers.</p></div>
      <div className="min-w-0 space-y-2"><Label htmlFor="rule-to">Last day (optional)</Label>
        <Input id="rule-to" type="date" className="min-h-11" value={draft.effective_to}
          onChange={event => store.setField({ effective_to: event.target.value })} />
        <p className="text-sm text-muted-foreground">Leave empty if the rule has no end date.</p></div>
      <div className="min-w-0 space-y-2"><Label htmlFor="rule-currency">Account bills in</Label>
        <select id="rule-currency" className={fieldClass} value={draft.billing_currency}
          onChange={event => store.setField({ billing_currency: event.target.value as Currency })}>
          {currencies.map(code => <option key={code} value={code}>{code}</option>)}
        </select></div>
      <div className="min-w-0 space-y-2"><Label htmlFor="rule-fee">Conversion fee (percent)</Label>
        <Input id="rule-fee" inputMode="decimal" autoComplete="off" className="min-h-11" value={draft.fee_percent}
          aria-describedby="rule-fee-hint" onChange={event => store.setField({ fee_percent: event.target.value })} />
        <p id="rule-fee-hint" className="text-sm text-muted-foreground">What the account adds on top of the exchange rate, for example 2.5. Enter 0 for none.</p></div>
      <div className="min-w-0 space-y-2 sm:col-span-2"><Label htmlFor="rule-rounding">Rounding</Label>
        <select id="rule-rounding" className={fieldClass} value={draft.rounding}
          onChange={event => store.setField({ rounding: event.target.value as Rounding })}>
          {roundings.map(mode => <option key={mode} value={mode}>{roundingLabels[mode]}</option>)}
        </select></div>
      <label className="flex min-h-11 min-w-0 items-center gap-3 sm:col-span-2">
        <input type="checkbox" className="size-5 shrink-0 accent-primary" checked={draft.enabled}
          onChange={event => store.setField({ enabled: event.target.checked })} />
        <span>Use this rule. Turn it off to keep it on file without applying it.</span>
      </label>
    </fieldset>
    {problemShown && problem && <p role="alert" data-focus="problem" tabIndex={-1} className={`text-destructive ${regionFocus}`}>{problem}</p>}
    {preview && <p className="break-words rounded bg-muted p-3 text-sm"><strong>{period({ effective_from: draft.effective_from, effective_to: draft.effective_to || null })}.</strong> {preview}</p>}
    <p className="text-sm text-muted-foreground">Edits stay here while you use other pages in this session. Nothing is saved until you press Save rule.</p>
    <div className="flex flex-wrap gap-2">
      <Button type="submit" className="min-h-11" disabled={locked || conflict?.kind === "stale"}>{save?.phase === "pending" ? "Saving rule…" : "Save rule"}</Button>
      <Button type="button" variant="outline" className={buttonClass} disabled={locked}
        onClick={() => { store.discard(); onFocus("add") }}>Discard edits</Button>
    </div>
  </form>
}
