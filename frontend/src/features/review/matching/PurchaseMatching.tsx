import { useEffect, useRef, useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { chargeIdentity, type MatchPreview } from "@/lib/api/currency-matching"
import { candidatePageSize } from "@/lib/api/currency-matching-client"
import { ledgerWriteBusy, subscribeLedgerWrite } from "@/lib/state/ledger-write-lock"
import { ChargeCard } from "./ChargeCard"
import { NativeCategoryEditor } from "./CategoryEditor"
import { currencyMatchStore as store } from "./store"
import { chargeName, conditionHelp, conditionLabel, differenceText, formatDay, formatMinor, incomingFundsText, outcomeText,
  purchaseTimeText, receiptSentences } from "./model"

const focus = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:ring-0"
const button = `min-h-11 h-auto whitespace-normal border-foreground/60 ${focus}`
const checkRow = "flex min-h-11 cursor-pointer items-start gap-3 rounded-sm py-2 focus-within:outline-2 focus-within:outline-foreground"

function Effects({ preview }: { preview: MatchPreview }) {
  const cost = preview.actual_cad_cost, charge = preview.charge, purchase = preview.purchase
  const value = preview.expected.expected_currency !== null && preview.value_difference_minor !== null
    ? `${differenceText(preview.expected.expected_currency, preview.value_difference_minor)} from the expected ${formatMinor(preview.expected.expected_currency, preview.expected.expected_amount_minor ?? 0)}`
    : "no expected amount to compare"
  const time = preview.time_distance.precision === "timestamp" && preview.time_distance.seconds !== null
    ? `${Math.round(preview.time_distance.seconds / 60)} minutes apart`
    : preview.time_distance.days === 0 ? "the same day" : `${preview.time_distance.days} calendar day(s) apart`
  return <section aria-label="What changes if you confirm" className="min-w-0 space-y-3 border-y py-4">
    <h4 className="font-semibold">What changes if you confirm</h4>
    <ul className="list-disc space-y-2 pl-5">
      <li className="wrap-anywhere">The {charge.account_name} charge of {formatMinor(charge.currency, charge.amount_minor)} on {formatDay(charge.date)}{charge.description ? ` (${charge.description})` : ""} becomes the PayPal purchase outgoing bank charge for the {purchase.account_name} purchase of {formatMinor(purchase.currency, purchase.amount_minor)} on {formatDay(purchase.date)}. It is {time} and {value}.</li>
      <li>{cost.after_cents !== null
        ? `The PayPal purchase counts ${formatMinor("CAD", cost.after_cents)} as actual spending, once, on ${formatDay(purchase.date)}. That charge no longer counts as separate spending.`
        : `The ${charge.account_name} charge is in ${charge.currency}, so it does not give the purchase a CAD value. The purchase stays out of CAD totals and keeps its "CAD value unavailable" flag.`}</li>
      {preview.created_source && <li>A record of this charge's currency is created so it can be linked. The imported {charge.account_name} row is not edited.</li>}
      <li>{preview.conditions_cleared.length ? `Clears: ${preview.conditions_cleared.map(conditionLabel).join(", ")}.` : "Clears no review condition."}{" "}
        {preview.conditions_remaining.length ? `Still open afterwards: ${preview.conditions_remaining.map(conditionLabel).join(", ")}.` : "Nothing remains open."}</li>
      <li>Checked against all {preview.pool.total} charge{preview.pool.total === 1 ? "" : "s"} for this purchase; {preview.pool.qualifying_count} qualif{preview.pool.qualifying_count === 1 ? "ies" : "y"} automatically. Your manual choice is recorded as a manual match.</li>
      {preview.protected_consent && <li>You are replacing the decision you made earlier on this {charge.account_name} charge.</li>}
    </ul>
    <p className="text-sm">Nothing is saved until you confirm. Conversion rows PayPal recorded stay as they are.</p>
  </section>
}

export function PurchaseMatching({ id }: { id: string }) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const busy = useSyncExternalStore(subscribeLedgerWrite, ledgerWriteBusy)
  const heading = useRef<HTMLHeadingElement>(null)
  const previewHeading = useRef<HTMLHeadingElement>(null)
  const previewButton = useRef<HTMLButtonElement>(null)
  const savedRef = useRef<HTMLDivElement>(null)
  const entry = state.entries[id] ?? store.entry(id)
  const { candidates, purchase, intent, preview } = entry
  useEffect(() => { heading.current?.focus({ preventScroll: true }); heading.current?.scrollIntoView({ block: "start" }) }, [id])
  const hasPreview = !!preview
  useEffect(() => { if (hasPreview) previewHeading.current?.focus({ preventScroll: false }) }, [hasPreview])
  const hasSaved = !!entry.saved
  useEffect(() => { if (hasSaved) savedRef.current?.focus() }, [hasSaved])
  const chosen = candidates?.items.find(item => chargeIdentity(item.charge) === intent?.identity) ?? null
  const needsConsent = !!chosen?.protections.includes("manual_decision")
  const outcome = candidates ? outcomeText(candidates) : null
  const locked = busy || entry.loading
  const total = candidates?.total ?? 0
  const first = candidates && candidates.items.length ? candidates.offset + 1 : 0
  const last = candidates ? candidates.offset + candidates.items.length : 0
  const [group_id] = id.split(":")
  return <section aria-labelledby="matching-heading" className="min-w-0 space-y-4 rounded-md border p-4">
    <h3 ref={heading} id="matching-heading" tabIndex={-1} className={`scroll-mt-4 text-lg font-semibold ${focus}`}>
      {purchase ? `Match ${purchase.description}` : "Match this PayPal purchase"}</h3>
    {purchase && <div className="min-w-0 space-y-2">
      <p className="wrap-anywhere">PayPal purchase: {purchase.description}, {formatMinor(purchase.currency, purchase.amount_minor)} on {formatDay(purchase.date)}, in {purchase.account_name}.</p>
      <p className="text-sm">{purchase.cad_amount_cents !== null
        ? `Counted as ${formatMinor("CAD", purchase.cad_amount_cents)} of actual spending.`
        : "No CAD value yet, so reports leave it out and mark their coverage incomplete."}</p>
      <p className="text-sm font-medium">{purchase.conditions.length ? purchase.conditions.map(conditionLabel).join(". ") + "." : "No open conditions."}</p>
      {purchase.conditions.includes("cad_value_unavailable") && <p className="text-sm">{conditionHelp.cad_value_unavailable}</p>}
    </div>}
    {entry.error && <div role="alert" className="space-y-2"><p>{entry.error}</p>
      <Button variant="outline" className={button} disabled={entry.loading} onClick={() => void store.refresh(id)}>Retry loading charges</Button></div>}
    {entry.loading && <p role="status">{candidates ? "Refreshing. The charges below may be out of date, so choosing is paused until this finishes." : "Loading the current charges…"}</p>}
    {candidates && <>
      <details className="min-w-0 text-sm">
        <summary className={`min-h-11 w-fit cursor-pointer rounded-sm py-3 ${focus}`}>How PayPal records this purchase</summary>
        <div className="space-y-2 pb-2">
          <p>{incomingFundsText()}</p>
          <p>Purchase time: {purchaseTimeText(candidates)}.</p>
          <p>PayPal's currency conversion rows are separate records, kept apart from the charges below.</p>
          <a className={`inline-flex min-h-11 items-center underline underline-offset-4 ${focus}`} href={`#review?paypal-group=${group_id}`}>Inspect conversion records and original PayPal rows</a>
        </div>
      </details>
      {outcome && <div className="min-w-0 space-y-1 rounded-md border border-foreground/40 p-3" role="status">
        <p className="font-medium">{outcome.title}</p>{outcome.body && <p className="text-sm">{outcome.body}</p>}</div>}
      {candidates.outcome.unavailable_expectations.length > 0 && <p className="text-sm">{candidates.outcome.unavailable_expectations.map(entry =>
        `${entry.account_name} has no expected amount for this purchase`).join(". ")}. Its charges are still listed, and cannot be chosen until an expected amount exists.</p>}
    </>}
    {entry.saved && <div ref={savedRef} tabIndex={-1} role="status" className={`space-y-1 rounded-md border border-foreground p-3 ${focus}`}>
      <p className="font-medium">Match saved</p>{receiptSentences(entry.saved).map(sentence => <p key={sentence} className="text-sm">{sentence}</p>)}</div>}
    {entry.message && <p role="status" className="text-sm font-medium">{entry.message}</p>}
    {candidates && candidates.purchase.state === "open" && <>
      <div className="flex flex-wrap items-center gap-3">
        <h4 className="font-semibold">Charges that could have paid for it ({total})</h4>
        <Button variant="outline" className={button} disabled={locked} onClick={() => void store.refresh(id)}>Refresh charges</Button>
      </div>
      <p className="text-sm">Ranked by how close each posted charge is to the purchase in time, then by how close its amount is to what that account was expected to charge.
        {candidates.incompatible_count > 0 && ` ${candidates.incompatible_count} other charge${candidates.incompatible_count === 1 ? " is" : "s are"} not listed because the account bills in a currency that cannot be compared.`}</p>
      {total === 0 && <p>No account has a charge that could have paid for this purchase. Import the statement that should contain it, then refresh. Everything here is recomputed from your current imports.</p>}
      {candidates.items.length > 0 && <ScrollRegion label="Ranked account charges" reserve={120}>
        <ol className="space-y-3">{candidates.items.map(item => <ChargeCard key={chargeIdentity(item.charge)} item={item}
          selected={item.charge && chargeIdentity(item.charge) === intent?.identity} disabled={locked}
          onChoose={description => store.select(id, item, chargeName(item, description))} />)}</ol>
      </ScrollRegion>}
      {total > candidatePageSize && <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" className={button} disabled={locked || candidates.offset === 0}
          onClick={() => void store.refresh(id, Math.max(0, candidates.offset - candidatePageSize))}>Previous charges</Button>
        <p className="text-sm">Showing {first} to {last} of {total}</p>
        <Button variant="outline" className={button} disabled={locked || last >= total}
          onClick={() => void store.refresh(id, candidates.offset + candidatePageSize)}>Next charges</Button>
      </div>}
    </>}
    {intent && <section aria-label="Your choice" className="min-w-0 space-y-3 border-t pt-4">
        <h4 className="wrap-anywhere font-semibold">Your choice: {intent.label}</h4>
        {!chosen && <p role="status" className="text-sm">This charge is not on the page shown. The preview still checks it against the current charges.</p>}
        {needsConsent && <label className={checkRow}>
          <input type="checkbox" className="mt-1 size-5 shrink-0 accent-primary" checked={entry.includeProtected} disabled={busy}
            onChange={event => store.consent(id, event.target.checked)} />
          <span>Replace my earlier decision on this {chosen?.account_name} charge with this match.</span></label>}
        <div className="flex flex-wrap gap-3">
          <Button ref={previewButton} className={button} variant="outline" disabled={locked || entry.previewing || (needsConsent && !entry.includeProtected)}
            onClick={() => void store.preview(id)}>{entry.previewing ? "Preparing preview…" : "Preview what changes"}</Button>
          <Button className={button} variant="ghost" disabled={busy} onClick={() => { store.clearSelection(id); heading.current?.focus() }}>Clear my choice</Button>
        </div>
        {preview && <div className="min-w-0 space-y-4">
          <h4 ref={previewHeading} tabIndex={-1} className={`scroll-mt-4 font-semibold ${focus}`}>Preview for your choice</h4>
          <Effects preview={preview} />
          <label className={checkRow}>
            <input type="checkbox" className="mt-1 size-5 shrink-0 accent-primary" checked={entry.confirmed} disabled={busy}
              onChange={event => store.confirm(id, event.target.checked)} />
            <span>I confirm this match as previewed above.</span></label>
          <div className="flex flex-wrap gap-3">
            <Button className={button} disabled={busy || !entry.confirmed || entry.loading} onClick={() => void store.apply(id)}>Confirm match</Button>
            <Button className={button} variant="outline" disabled={busy} onClick={() => { store.cancelPreview(id); previewButton.current?.focus() }}>Cancel preview</Button>
          </div>
        </div>}
      </section>}
    {purchase && <NativeCategoryEditor purchase={purchase} />}
  </section>
}
