import { useEffect, useRef } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { formatCadCents } from "@/lib/money/cad"
import { useOverviewSession } from "./session"

export function ContributionDetails() {
  const { store, state } = useOverviewSession(), drill = state.drilldown
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (drill) heading.current?.focus() }, [drill?.label, drill?.snapshot]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!drill) return null
  const page = drill.loaded
  return <section className="min-w-0 space-y-3 rounded-lg border p-4" aria-labelledby="contribution-title">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 ref={heading} tabIndex={-1} id="contribution-title" className="text-lg font-semibold">{drill.label}: contributions</h2>
      <Button variant="outline" onClick={store.closeContributions}>Close contributions</Button></div>
    <p className="text-sm">{drill.scope.month} · {drill.scope.include_irregular ? "All spending" : "Regular only"} · {drill.scope.basis}. Signed report contributions total {formatCadCents(drill.expectedTotal)}.</p>
    <p className="text-sm text-muted-foreground">A contribution may be a posted expense, an offset, an allocation or an unallocated plan remainder. Source amounts are not necessarily the amount attributed to this month.</p>
    <p role="status" className="text-sm">{drill.loading ? "Loading contributions…" : page ? `${page.total} contributing records.` : ""}</p>
    {drill.error && <Alert variant="destructive"><AlertTitle>Report snapshot needs refreshing</AlertTitle><AlertDescription>{drill.error}<Button variant="outline" onClick={() => void store.load()}>Refresh report</Button></AlertDescription></Alert>}
    {page && <><ScrollRegion label="Signed report contributions" reserve={76}>
      <table className="w-full text-sm"><caption className="sr-only">Contributions to the selected report total</caption>
        <thead className="sticky top-0 bg-background"><tr>{["Source / explanation", "Category", "Contribution (CAD)", "Original amount (CAD)"].map(label => <th key={label} scope="col" className="p-3 text-start">{label}</th>)}</tr></thead>
        <tbody>{page.items.map(row => <tr key={row.contribution_id} className="border-t">
          <td className="min-w-48 max-w-96 break-words p-3 [overflow-wrap:anywhere]">
            {row.transaction_id === null ? <span>{row.description}</span> :
              <a href={`#transactions?transaction_id=${row.transaction_id}`} className="inline-flex min-h-11 items-center underline underline-offset-4">{row.description}</a>}
            <p className="text-xs text-muted-foreground">{row.origin.replaceAll("_", " ")} · {row.source_date ?? "No source payment date"}{row.account ? ` · ${row.account}` : ""}</p>
          </td><td className="p-3">{row.category ?? "Unallocated plan"}{row.irregular ? " · Irregular" : ""}</td>
          <td className="whitespace-nowrap p-3 text-end tabular-nums">{formatCadCents(row.contribution_cents)}</td>
          <td className="whitespace-nowrap p-3 text-end tabular-nums">{row.source_amount_cents === null ? "Not supplied" : formatCadCents(row.source_amount_cents)}</td>
        </tr>)}</tbody></table></ScrollRegion>
      {!page.items.length && <p>No contributions in this snapshot.</p>}
      <div className="flex flex-wrap items-center gap-3"><Button variant="outline" disabled={drill.loading || page.offset === 0} onClick={() => void store.loadContributions(Math.max(0, page.offset - page.limit))}>Previous contributions</Button>
        <p className="text-sm">{page.total ? page.offset + 1 : 0}–{page.offset + page.items.length} of {page.total}</p>
        <Button variant="outline" disabled={drill.loading || page.offset + page.items.length >= page.total} onClick={() => void store.loadContributions(page.offset + page.limit)}>Next contributions</Button></div></>}
  </section>
}
