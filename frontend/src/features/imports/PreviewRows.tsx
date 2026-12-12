import { formatCadCents } from "@/lib/money/cad"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import type { GenericImportPreview } from "../../lib/api/ledger.ts"

export function PreviewRows({ preview, selected, disabled, toggle }: {
  preview: GenericImportPreview; selected: number[]; disabled: boolean; toggle: (index: number) => void
}) {
  return <ScrollRegion label="Preview rows" reserve={80} className="rounded border"><ul aria-label="Preview rows" className="divide-y">
    {preview.rows.map((row, index) => <li key={`${row.source_row}-${index}`} className="min-w-0 p-3">
      <label className="flex min-w-0 items-start gap-3">
        <input type="checkbox" className="mt-1 size-5 shrink-0 accent-primary" aria-label={`Select source row ${row.source_row}`}
          disabled={disabled} checked={selected.includes(index)} onChange={() => toggle(index)} />
        <span className="min-w-0 flex-1 space-y-1">
          <span className="block text-sm text-muted-foreground">Source row {row.source_row} · {row.date}</span>
          <span className="block whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{row.description}</span>
          {row.details && <span className="block whitespace-pre-wrap break-words text-sm text-muted-foreground [overflow-wrap:anywhere]">{row.details}</span>}
          <span className="block tabular-nums">{formatCadCents(row.amount_cents)} CAD</span>
          {row.possible_duplicate && <span className="block text-sm font-medium">Possible historical overlap — review before selecting</span>}
        </span>
      </label>
    </li>)}
  </ul></ScrollRegion>
}
