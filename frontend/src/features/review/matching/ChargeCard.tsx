import { Button } from "@/components/ui/button"
import { OriginalSourceRow } from "@/components/shared/OriginalSourceRow"
import type { CandidateItem } from "@/lib/api/currency-matching"
import { useChargeDescription } from "./useChargeDescription"
import { chargeHeadline, chargeName, limitText, protectionText, rateText, timeText, valueText } from "./model"

const focus = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:ring-0"

export function ChargeCard({ item, selected, disabled, onChoose }: {
  item: CandidateItem; selected: boolean; disabled: boolean; onChoose(description: string | null): void
}) {
  const rate = rateText(item), headline = chargeHeadline(item), description = useChargeDescription(item.charge)
  return <li className={`min-w-0 space-y-3 rounded-md border p-4 ${selected ? "border-foreground border-2" : ""}`} aria-label={`Charge ${item.rank}: ${chargeName(item, description)}`}>
    <div className="space-y-1">
      <p className="text-sm text-muted-foreground">{item.rank === 1 ? "Closest in time, then in amount" : `Number ${item.rank} by time, then by amount`}</p>
      <h4 className="wrap-anywhere font-semibold">{headline}</h4>
      <p className="wrap-anywhere">{description ?? "Reading the description from the original row…"}</p>
    </div>
    <dl className="grid min-w-0 gap-x-4 gap-y-2 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]">
      <dt className="font-medium">When</dt>
      <dd>{timeText(item)}</dd>
      <dt className="font-medium">Amount</dt>
      <dd>{valueText(item)}</dd>
      {rate && <><dt className="font-medium">How it was worked out</dt><dd>{rate}</dd></>}
      <dt className="font-medium">Automatic matching</dt>
      <dd>{limitText(item)}</dd>
      {item.protections.length > 0 && <><dt className="font-medium">Protected</dt>
        <dd className="space-y-1">{item.protections.map(code => <span key={code} className="block">{protectionText(code, item.account_name)}</span>)}</dd></>}
      {item.claimed_by.length > 0 && <><dt className="font-medium">Competing purchase</dt>
        <dd>{item.claimed_by.length === 1 ? "One other PayPal purchase" : `${item.claimed_by.length} other PayPal purchases`} also qualify for this charge.</dd></>}
    </dl>
    {item.charge.import_id !== null && item.charge.source_row !== null
      ? <OriginalSourceRow row={{ account: item.account_name, import_id: item.charge.import_id, source_row: item.charge.source_row,
        ...(item.charge.transaction_id !== null ? { id: item.charge.transaction_id } : {}) }} />
      : <p className="text-sm">The original row for this {item.account_name} charge is not recorded.</p>}
    <Button variant={selected ? "default" : "outline"} aria-pressed={selected}
      className={`min-h-11 h-auto whitespace-normal border-foreground/60 ${focus}`} disabled={disabled || item.expected.status !== "available"}
      aria-label={`${selected ? "Chosen" : "Choose"} ${chargeName(item, description)}`}
      onClick={() => onChoose(description)}>{selected ? "Chosen. Preview below." : item.expected.status !== "available" ? "Cannot choose: no expected amount" : "Choose this charge"}</Button>
  </li>
}
