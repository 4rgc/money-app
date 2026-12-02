import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { currencies, type Currency } from "../../lib/api/conversion-rules"
import { useAccountRules } from "./session"
import { expectedSentence } from "./session-store"
import { formatMinor, period, rateText, roundingLabels, unavailableReason } from "./model"
import { buttonClass, fieldClass, regionFocus } from "./styles"

export function ExpectedChargeCheck() {
  const { store, state } = useAccountRules()
  const { calc, read } = state
  if (!read) return null
  const result = calc.result
  const rule = result?.rule_id ? read.rules.find(item => item.rule_id === result.rule_id) : undefined
  return <section aria-labelledby="calc-heading" className="min-w-0 space-y-3 rounded border p-4">
    <h3 id="calc-heading" className="font-semibold">Check an expected charge</h3>
    <p className="text-sm text-muted-foreground">Try a purchase to see what {read.account_name} should charge. This uses the saved rules above, not unsaved edits.</p>
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
      <div className="min-w-0 space-y-2"><Label htmlFor="calc-currency">Purchase currency</Label>
        <select id="calc-currency" className={fieldClass} value={calc.currency}
          onChange={event => store.setCalc({ currency: event.target.value as Currency })}>
          {currencies.map(code => <option key={code} value={code}>{code}</option>)}
        </select></div>
      <div className="min-w-0 space-y-2"><Label htmlFor="calc-date">Purchase date</Label>
        <Input id="calc-date" type="date" className="min-h-11" value={calc.date}
          onChange={event => store.setCalc({ date: event.target.value })} /></div>
      <div className="min-w-0 space-y-2"><Label htmlFor="calc-amount">Purchase amount</Label>
        <Input id="calc-amount" inputMode="decimal" autoComplete="off" className="min-h-11" value={calc.amount}
          onChange={event => store.setCalc({ amount: event.target.value })} /></div>
    </div>
    <Button variant="outline" className={buttonClass} disabled={calc.phase === "loading"}
      onClick={() => void store.calculate().then(() => document.querySelector<HTMLElement>('[data-focus="calc"]')?.focus())}>
      {calc.phase === "loading" ? "Calculating…" : "Calculate expected charge"}
    </Button>
    <div role="status" data-focus="calc" tabIndex={-1} className={`min-w-0 space-y-2 break-words ${regionFocus}`}>
      {calc.phase === "error" && <p className="text-destructive">{calc.message}</p>}
      {calc.phase === "ready" && result && calc.shown && (result.status === "available" ? <>
        <p className="font-medium">{expectedSentence(calc)}</p>
        <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
          {result.method === "account_rule" && <>
            <dt className="text-muted-foreground">Rate asked for</dt><dd>{result.rate_requested_date}</dd>
            <dt className="text-muted-foreground">Rate used</dt>
            <dd>{result.rate_date}{result.used_preceding_business_day
              ? `, the last day the Bank of Canada published before ${result.rate_requested_date}` : ", published that day"}</dd>
            <dt className="text-muted-foreground">Exchange rate</dt>
            <dd>1 {calc.shown.currency} = {rateText(result.rate_numerator!, result.rate_denominator!)} {result.expected_currency}</dd>
            <dt className="text-muted-foreground">Fee</dt>
            <dd>{result.fee_applied ? `${rule?.fee_percent ?? ""}% (multiplier ${result.fee_multiplier})` : "None"}</dd>
          </>}
          <dt className="text-muted-foreground">Rounding</dt><dd>{result.rounding ? roundingLabels[result.rounding] : ""}</dd>
          {rule && <><dt className="text-muted-foreground">Rule used</dt><dd>Revision {rule.revision}, {period(rule)}</dd></>}
        </dl>
        <p className="text-sm text-muted-foreground">This is a prediction. The charge that actually posted stays the real cost.</p>
      </> : <>
        <p className="font-medium">No expected charge for {formatMinor(calc.shown.amount_minor, calc.shown.currency)} on {calc.shown.date}.</p>
        <p>{unavailableReason(result.reason ?? "", read.account_name, calc.shown.currency, calc.shown.date)}</p>
      </>)}
    </div>
  </section>
}
