import { useEffect, useState } from "react"
import { OriginalSourceRow } from "@/components/shared/OriginalSourceRow"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { Button } from "@/components/ui/button"
import { createApiClient } from "@/lib/api/client"
import type { CategorizationGroup } from "@/lib/api/categorization"
import type { ReviewTransactionPage } from "@/lib/api/review-transactions"
import { formatCadCents } from "@/lib/money/cad"
import { PurchaseCategoryEditor } from "./PurchaseCategoryEditor"

const api = createApiClient()
const PAGE_SIZE = 20
type Loaded = { key: string; page?: ReviewTransactionPage; error?: string }

/** Mounted by group + revision; page reads never alter drafts or confirmation. */
export function ReviewTransactions({ group, onReload, blocked }: { group: CategorizationGroup; onReload(): void; blocked: boolean }) {
  const [expanded, setExpanded] = useState(false)
  return <details className="min-w-0" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary data-purchase-disclosure className="min-h-11 w-fit cursor-pointer rounded-sm py-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
      View {group.occurrences} transaction{group.occurrences === 1 ? "" : "s"}
    </summary>
    {expanded && <TransactionPage key={group.revision} group={group} onReload={onReload} blocked={blocked} />}
  </details>
}

function TransactionPage({ group, onReload, blocked }: { group: CategorizationGroup; onReload(): void; blocked: boolean }) {
  const [offset, setOffset] = useState(0)
  const [retry, setRetry] = useState(0)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const requestKey = `${offset}:${retry}`
  useEffect(() => {
    let current = true
    async function load() {
      try {
        const result = await api.reviewTransactions(group.id, group.revision, offset, PAGE_SIZE)
        if (!current) return
        if (result.status === "ok" && result.value.total === group.occurrences) {
          setLoaded({ key: requestKey, page: result.value })
        } else {
          setLoaded({ key: requestKey, error: result.status === "conflict" ||
            (result.status === "failed" && !result.retryable)
            ? "Could not verify this review group's current transactions. Reload the queue before inspecting its transactions."
            : "Could not verify the transactions for this group. Retry, or reload the queue if it changed." })
        }
      } catch {
        if (!current) return
        setLoaded({ key: requestKey, error: "Could not load transactions for this group. Retry loading." })
      }
    }
    void load()
    return () => { current = false }
  }, [group.id, group.revision, group.occurrences, offset, requestKey])
  const current = loaded?.key === requestKey ? loaded : null
  const page = current?.page
  return <section aria-label="Transactions in this group" className="min-w-0 space-y-3 rounded-md border p-3">
    <h3 className="font-medium">Transactions in this group</h3>
    <p className="text-xs text-muted-foreground">
      Newest imported date first. Dates are from the statement, not verified purchase times.
      Open an original source row for any retained time or other context.
    </p>
    {!current && <p role="status" className="text-sm">Loading group transactions…</p>}
    {current?.error && <div className="space-y-2">
      <p role="alert" className="text-sm">{current.error}</p>
      <Button className="min-h-11 whitespace-normal" size="sm" variant="outline" onClick={() => setRetry(value => value + 1)}>Retry transactions</Button>
      <Button className="min-h-11 whitespace-normal" size="sm" variant="outline" onClick={onReload}>Reload review queue</Button>
    </div>}
    {page && <>
      <ScrollRegion label="Purchases in this group" reserve={80}>
      <ul className="min-w-0 space-y-3">
        {page.transactions.map(row => <li key={row.id} className="min-w-0 space-y-2 rounded-md bg-muted/40 p-3 text-sm">
          <dl className="grid min-w-0 grid-cols-2 gap-2">
            <div><dt className="text-xs text-muted-foreground">Imported date</dt><dd><time dateTime={row.date}>{row.date}</time></dd></div>
            <div><dt className="text-xs text-muted-foreground">Signed CAD amount</dt><dd className="break-words tabular-nums">{formatCadCents(row.amount_cents)}</dd></div>
            <div className="col-span-2"><dt className="text-xs text-muted-foreground">Account</dt><dd className="break-words [overflow-wrap:anywhere]">{row.account}</dd></div>
          </dl>
          <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{row.description}</p>
          <p className="text-xs text-muted-foreground">Import {row.import_id} · row {row.source_row}</p>
          <OriginalSourceRow row={row} />
          <PurchaseCategoryEditor row={row} group={group} blocked={blocked} />
        </li>)}
      </ul>
      </ScrollRegion>
      {!page.transactions.length && <p className="text-sm">No transactions on this page.</p>}
    </>}
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <Button className="min-h-11 whitespace-normal" size="sm" variant="outline" disabled={!page || offset === 0}
        onClick={() => setOffset(value => Math.max(0, value - PAGE_SIZE))}>Previous transactions</Button>
      <span aria-live="polite">{page ? `${Math.min(offset + 1, page.total)}–${Math.min(offset + PAGE_SIZE, page.total)} of ${page.total} transactions` : "Transaction page loading"}</span>
      <Button className="min-h-11 whitespace-normal" size="sm" variant="outline" disabled={!page || offset + PAGE_SIZE >= page.total}
        onClick={() => setOffset(value => value + PAGE_SIZE)}>Next transactions</Button>
    </div>
  </section>
}
