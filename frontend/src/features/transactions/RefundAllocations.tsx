import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import type { Transaction } from "@/lib/api/ledger"
import { formatCadCents } from "@/lib/money/cad"
import { useAllocationsSession } from "./session"
export function RefundAllocations({ row }: { row: Transaction }) {
  const { store, state } = useAllocationsSession(), entry = store.entry(row.id)
  const [unlinkConfirm, setUnlinkConfirm] = useState(false)
  useEffect(() => { void store.load(row.id) }, [store, row.id])
  const draft = entry.draft, saved = entry.loaded?.reimbursements[0]
  const originals = entry.loaded ? [...entry.loaded.linked_originals,
    ...entry.loaded.candidates.filter(candidate => !entry.loaded!.linked_originals.some(linked => linked.id === candidate.id))] : []
  return <section className="min-w-0 space-y-4 border-t pt-4 [&_button]:h-auto [&_button]:max-w-full [&_button]:min-h-11 [&_button]:whitespace-normal [&_input]:min-h-11" aria-labelledby={`refund-allocation-title-${row.id}`}>
    <h3 id={`refund-allocation-title-${row.id}`} className="font-semibold">Refund and reimbursement allocations</h3>
    <p className="text-sm text-muted-foreground">Link this positive receipt to original expenses only after inspecting their evidence. Linked amounts inherit the original month, category, regularity and group. A suggestion is not a confirmed match; raw amounts and dates stay unchanged.</p>
    <Button variant="outline" disabled={entry.loading || !!state.write} onClick={() => void store.load(row.id)}>Load saved allocations and originals</Button>
    <p role="status" className="text-sm">{entry.loading ? "Loading allocations and eligible originals…" : entry.message}</p>
    {entry.error && <p role="alert">{entry.error} Retained values are stale.</p>}
    {state.write?.status === "uncertain" && <Alert><AlertTitle>Allocation save needs verification</AlertTitle><AlertDescription className="space-y-3">
      <p>Transaction {state.write.incoming} has an unresolved allocation save. Switching records does not release its lock.</p>
      <Button variant="outline" disabled={state.reconciling} onClick={() => void store.reconcile()}>Check saved allocation operation</Button></AlertDescription></Alert>}
    {saved && <div className="space-y-2"><h4 className="font-medium">Saved allocation set (revision {saved.revision})</h4>
      <ul>{saved.allocations.map(allocation => <li key={allocation.expense_transaction_id} className="text-sm">
        <a className="inline-flex min-h-11 items-center underline" href={`#transactions?transaction_id=${allocation.expense_transaction_id}`}>Original transaction {allocation.expense_transaction_id}</a>: {formatCadCents(allocation.amount_cents)}
      </li>)}</ul><p className="text-sm">Unallocated remainder classification: {saved.remainder_kind}.</p></div>}
    {draft && entry.loaded && <form className="space-y-4" onSubmit={event => { event.preventDefault(); void store.save(row.id) }}>
      <p className="text-sm">Incoming source: {formatCadCents(entry.loaded.incoming_transaction!.amount_cents)} · {entry.loaded.incoming_transaction!.date}. Enter each amount to link, or leave blank to exclude that original.</p>
      {Object.entries(draft.amounts).some(([, amount]) => amount.trim()) && <div className="space-y-2">
        <h4 className="text-sm font-medium">Current allocation draft across all pages</h4>
        <ul className="text-sm">{Object.entries(draft.amounts).filter(([, amount]) => amount.trim()).map(([id, amount]) =>
          <li key={id} className="flex flex-wrap items-center justify-between gap-2"><span>Transaction {id}: draft CAD {amount}</span>
            <Button type="button" variant="outline" onClick={() => store.edit(row.id, { ...draft.amounts, [id]: "" }, draft.remainder)}>Remove draft link to {id}</Button></li>)}</ul>
      </div>}
      <ScrollRegion label="Eligible original expenses and allocation draft" reserve={32}>
        <ul className="divide-y">{originals.map(original => <li key={original.id} className="space-y-2 py-3">
          <a className="inline-flex min-h-11 items-center break-words underline [overflow-wrap:anywhere]" href={`#transactions?transaction_id=${original.id}`}>{original.description}</a>
          <p className="text-xs text-muted-foreground">{original.date} · {original.account} · {original.category}{original.irregular ? " · Irregular" : ""}{original.group_name ? ` · ${original.group_name}` : ""}</p>
          <p className="text-sm">Source {formatCadCents(original.amount_cents)} · available to this receipt {formatCadCents(original.available_cents)}.</p>
          <p className="text-xs text-muted-foreground">{original.reason}</p>
          <label className="block text-sm font-medium" htmlFor={`allocation-${row.id}-${original.id}`}>Allocate to transaction {original.id} (CAD)</label>
          <Input id={`allocation-${row.id}-${original.id}`} inputMode="decimal" value={draft.amounts[original.id] ?? ""}
            onChange={event => store.edit(row.id, { ...draft.amounts, [original.id]: event.target.value }, draft.remainder)} />
        </li>)}</ul>
      </ScrollRegion>
      <div className="flex flex-wrap items-center gap-3"><Button type="button" variant="outline" disabled={entry.loading || !!state.write || entry.loaded.candidate_offset === 0}
        onClick={() => void store.load(row.id, Math.max(0, entry.loaded!.candidate_offset - entry.loaded!.candidate_limit))}>Previous original expenses</Button>
        <p className="text-sm">{entry.loaded.candidate_total} eligible originals · offset {entry.loaded.candidate_offset}. Saved links stay visible on every page.</p>
        <Button type="button" variant="outline" disabled={entry.loading || !!state.write || entry.loaded.candidate_offset + entry.loaded.candidate_limit >= entry.loaded.candidate_total}
          onClick={() => void store.load(row.id, entry.loaded!.candidate_offset + entry.loaded!.candidate_limit)}>Next original expenses</Button></div>
      {!entry.loaded.candidates.length && <p>No eligible earlier original expenses in this loaded snapshot. Unlinked money retains its explicit remainder classification.</p>}
      <label className="block text-sm font-medium" htmlFor={`allocation-remainder-${row.id}`}>Unallocated remainder classification</label>
      <select id={`allocation-remainder-${row.id}`} className="min-h-11 w-full rounded-md border bg-background px-3" value={draft.remainder}
        onChange={event => store.edit(row.id, draft.amounts, event.target.value as typeof draft.remainder)}>
        <option value="expense">Expense offset in the posted month</option><option value="income">Income</option><option value="unreviewed">Unreviewed</option>
      </select>
      {entry.conflict && <Alert><AlertTitle>Allocation baseline changed</AlertTitle><AlertDescription className="space-y-3">
        <p>Load current saved allocations, compare capacities and explicitly retain or replace your draft.</p>
        <Button variant="outline" disabled={entry.loading || !!state.write || !!entry.error || !entry.rebaseReady} onClick={() => store.rebase(row.id, true)}>Keep allocation draft on loaded baselines</Button>
        <Button variant="outline" disabled={entry.loading || !!state.write || !!entry.error || !entry.rebaseReady} onClick={() => store.rebase(row.id, false)}>Use saved allocations</Button>
      </AlertDescription></Alert>}
      <Button type="submit" disabled={entry.loading || !!entry.error || !!state.write || entry.conflict}>Save allocations</Button>
      {!!saved?.allocations.length && <div className="space-y-3"><Button type="button" variant="outline" disabled={!!state.write} onClick={() => setUnlinkConfirm(true)}>Unlink all allocations</Button>
        {unlinkConfirm && <Alert><AlertTitle>Remove every link for this receipt?</AlertTitle><AlertDescription className="space-y-3">
          <p>This saves an empty allocation set with the displayed remainder classification. Original expenses regain their linked amounts; source records remain intact.</p>
          <Button type="button" disabled={entry.loading || !!entry.error || !!state.write || entry.conflict} onClick={() => { setUnlinkConfirm(false); void store.save(row.id, true) }}>Confirm unlink all</Button>
          <Button type="button" variant="outline" onClick={() => setUnlinkConfirm(false)}>Keep links</Button>
        </AlertDescription></Alert>}</div>}
    </form>}
  </section>
}
