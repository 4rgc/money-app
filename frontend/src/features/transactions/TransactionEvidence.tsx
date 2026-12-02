import { OriginalSourceRow } from "@/components/shared/OriginalSourceRow"
import type { Transaction } from "@/lib/api/ledger"
import { formatCadCents } from "@/lib/money/cad"

export function TransactionEvidence({ row }: { row: Transaction }) {
  return (
    <section aria-label="Imported transaction evidence" className="min-w-0 space-y-3">
      <h3 className="font-medium">Imported evidence · read only</h3>
      <p className="text-sm text-muted-foreground">Normalized imported fields are shown below. Open Original source row to inspect the unchanged cells and import mapping separately.</p>
      <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{row.description}</p>
      <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm">
        <div><dt className="text-muted-foreground">Date</dt><dd>{row.date}</dd></div>
        <div><dt className="text-muted-foreground">Signed CAD amount</dt><dd className="tabular-nums">{formatCadCents(row.amount_cents)}</dd></div>
        <div><dt className="text-muted-foreground">Account</dt><dd className="break-words [overflow-wrap:anywhere]">{row.account}</dd></div>
        <div><dt className="text-muted-foreground">Source</dt><dd>Import {row.import_id} · row {row.source_row}</dd></div>
      </dl>
      {row.transfer_status === "paired" && row.paired_transaction_id !== null &&
        <p className="text-sm font-medium">Personal transfer · paired transaction {row.paired_transaction_id}. Pairing details are read only.</p>}
      {row.transfer_status === "legacy" &&
        <p className="text-sm font-medium">Previously confirmed transfer · no counterpart is recorded. This history was not paired by the current workflow.</p>}
      {row.possible_duplicate && <p className="text-sm">Possible duplicate · retained for review, not proven duplicate.</p>}
      {row.classification_status && <p className="text-sm">Classification: {row.classification_status}{row.classification_status === "review" ? " · Saved rule needs review" : ""}</p>}
      {row.merchant_name && <p className="break-words text-sm [overflow-wrap:anywhere]">Merchant: {row.merchant_name}. Identity alone does not establish a category.</p>}
      <OriginalSourceRow key={JSON.stringify([row.id, row.import_id, row.source_row, row.account])} row={row} />
      <details className="min-w-0">
        <summary className="w-fit cursor-pointer rounded-sm py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring">Technical provenance</summary>
        <dl className="space-y-2 text-sm">
          <div><dt>Transaction ID</dt><dd>{row.id}</dd></div>
          <div><dt>Normalized signed CAD cents</dt><dd>{row.amount_cents}</dd></div>
          <div><dt>Merchant source / ID</dt><dd className="break-words [overflow-wrap:anywhere]">{row.merchant_source || "Not provided"} / {row.merchant_id || "Not provided"}</dd></div>
          <div><dt>Category provenance</dt><dd className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{row.category_provenance || "Not provided"}</dd></div>
        </dl>
      </details>
    </section>
  )
}
