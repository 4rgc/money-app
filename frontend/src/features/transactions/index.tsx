import { useEffect } from "react"
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { formatCadCents } from "@/lib/money/cad"
import { emptyFilters, filterError, filterTransactions, kindLabels, transactionKey } from "./model"
import { useTransactionsSession } from "./session"
import { TransactionFilters } from "./TransactionFilters"
import { TransactionEditor } from "./TransactionEditor"

export { TransactionsSessionProvider } from "./session"

export function TransactionsScreen() {
  const { store, state } = useTransactionsSession()
  useEffect(() => {
    void store.refresh()
    void store.loadMerchants()
    const readAlias = () => {
      if (window.location.hash.toLowerCase() === "#transaction-review")
        store.setFilters({ ...store.getSnapshot().filters, pending: true })
    }
    readAlias()
    window.addEventListener("hashchange", readAlias)
    return () => window.removeEventListener("hashchange", readAlias)
  }, [store])
  const rows = filterTransactions(state.rows, state.filters)
  const selected = state.rows.find((row) => row.id === state.selected)
  const filteredSelection = selected && !rows.some((row) => row.id === selected.id)
  const knowledge = state.knowledgeWrite
  return (
    <div className="mx-auto flex w-full min-w-0 max-w-7xl flex-col gap-6">
      <header className="space-y-1">
        <p className="text-sm text-muted-foreground">Browse read-only imported fields and edit derived review fields. CAD amounts keep their signed integer cents.</p>
      </header>
      <TransactionFilters />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" disabled={state.loading} onClick={() => void store.refresh()}>Refresh transactions</Button>
        <p role="status" className="text-sm">{state.loading ? "Loading transactions…" : state.loaded ? `${rows.length} of ${state.rows.length} loaded transactions match.` : ""}</p>
      </div>
      {state.error && <Alert variant="destructive">
        <AlertTitle>Could not refresh transactions</AlertTitle>
        <AlertDescription>{state.error} {state.loaded ? "Previously loaded records are stale. Local filters still apply to that last loaded snapshot; drafts are retained." : "No transactions loaded."}</AlertDescription>
      </Alert>}
      {knowledge && <Alert>
        <AlertTitle>{knowledge.status === "pending" ? "Merchant knowledge save pending" : "Merchant knowledge write unresolved"}</AlertTitle>
        <AlertDescription className="space-y-3">
          <p>Transaction {knowledge.id}. {knowledge.status === "pending" ? "Knowledge forms are frozen until the write returns." : "Knowledge forms remain frozen across navigation. Do not replay this write."}</p>
          <p className="break-words [overflow-wrap:anywhere]">{state.knowledgeMessages[transactionKey(knowledge.id)]}</p>
          {knowledge.status === "uncertain" && <Button variant="outline" disabled={state.knowledgeReconciling} onClick={() => void store.reconcileKnowledge()}>Reload saved state</Button>}
          {state.knowledgeCandidates.map((merchant) => <Button key={merchant.id} variant="outline"
            className="h-auto min-h-9 whitespace-normal break-words"
            disabled={state.knowledgeReconciling}
            onClick={() => store.useExistingMerchant(merchant.id)}>
            Use existing merchant: {merchant.name} · {merchant.country || "Unknown country"} · ID {merchant.id}
          </Button>)}
        </AlertDescription>
      </Alert>}
      <div className="grid min-w-0 items-start gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section aria-label="Transaction results" className="min-w-0 space-y-3">
          <h2 className="text-section-title font-semibold">Saved transactions</h2>
          <p className="text-sm text-muted-foreground">All records are read locally; there is no server pagination. Select a transaction to inspect available evidence and edit it.</p>
          {state.loaded && !rows.length && !filterError(state.filters) && (
            <div className="space-y-3 rounded-lg border p-4">
              <p>{state.rows.length ? "No transactions match these filters." : "No imported transactions yet. Import a statement to begin."}</p>
              {state.rows.length > 0 && <Button variant="outline" onClick={() => store.setFilters({ ...emptyFilters })}>Clear all filters</Button>}
            </div>
          )}
          {rows.length > 0 && <ScrollRegion label="Transactions table, horizontally scrollable" className="rounded-lg border" reserve={32}>
            <table className="w-full text-start text-sm">
              <caption className="sr-only">Filtered saved transactions; select a description to edit</caption>
              <thead className="sticky top-0 border-b bg-background">
                <tr>{["Date", "Description / merchant", "CAD amount", "Type", "Category", "Regularity", "Account"].map((label) => <th key={label} scope="col" className="p-3 text-start font-medium">{label}</th>)}</tr>
              </thead>
              <tbody>{rows.map((row) => <tr key={row.id} data-testid={`transaction-row-${row.id}`} className={state.selected === row.id ? "border-b bg-accent/50" : "border-b last:border-0"}>
                <td className="whitespace-nowrap p-3 align-top">{row.date}</td>
                <td className="min-w-44 max-w-80 p-3 align-top">
                  <button type="button" className="w-full rounded-sm text-start underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
                    aria-pressed={state.selected === row.id} onClick={() => store.select(row.id)}>
                    <span className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{row.description}</span>
                  </button>
                  {row.merchant_name && <p className="break-words text-muted-foreground [overflow-wrap:anywhere]">{row.merchant_name}</p>}
                  {state.drafts[transactionKey(row.id)] && <Badge variant="outline">Draft retained</Badge>}
                  {state.writes[transactionKey(row.id)] && <Badge variant="outline">{state.writes[transactionKey(row.id)].status}</Badge>}
                </td>
                <td className="whitespace-nowrap p-3 align-top tabular-nums">{formatCadCents(row.amount_cents)}</td>
                <td className="p-3 align-top">{kindLabels[row.kind]}</td>
                <td className="max-w-40 break-words p-3 align-top [overflow-wrap:anywhere]">{row.category}</td>
                <td className="p-3 align-top">{row.irregular ? "Irregular" : "Regular"}</td>
                <td className="max-w-40 break-words p-3 align-top [overflow-wrap:anywhere]">{row.account}</td>
              </tr>)}</tbody>
            </table>
          </ScrollRegion>}
        </section>
        <div className="min-w-0 space-y-3">
          {filteredSelection && <p className="text-sm text-muted-foreground">The selected transaction is outside the current filters. Its draft remains available below.</p>}
          {selected ? <TransactionEditor key={selected.id} row={selected} /> : <p className="rounded-lg border p-4 text-sm text-muted-foreground">Select a transaction to view imported evidence and edit review fields. Drafts remain in this session when you filter or navigate away.</p>}
        </div>
      </div>
    </div>
  )
}
