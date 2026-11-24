import type { parseImportPreview, Transaction } from "../../lib/api/ledger.ts"

export type Preview = ReturnType<typeof parseImportPreview>
export type Mapping = {
  date: string; description: string; amount: string
  date_format: string; expense_positive: boolean; institution: string
}
export type Setup = { source: string; filename: string; account: string; accountId: number | null; mapping: Mapping }
export const initialSetup: Setup = {
  source: "", filename: "", account: "", accountId: null,
  mapping: { date: "Date", description: "Description", amount: "Amount",
    date_format: "%Y-%m-%d", expense_positive: false, institution: "" },
}
export type FrozenOperation = {
  setup: Setup; preview: Preview; selected: number[]; before: Transaction[]
}

export async function readImportFile(file: Pick<File, "size" | "arrayBuffer">): Promise<string> {
  if (file.size > 2_000_000) throw new Error("Import must be UTF-8 CSV/TSV, at most 2 MB.")
  const bytes = await file.arrayBuffer()
  if (bytes.byteLength > 2_000_000) throw new Error("Import must be UTF-8 CSV/TSV, at most 2 MB.")
  try {
    // Retain BOM: replay identity and immutable source belong to the backend.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error("Import must be UTF-8 CSV/TSV, at most 2 MB.")
  }
}

export function verifyLedger(operation: FrozenOperation, ledger: Transaction[]): string {
  const oldIds = new Set(operation.before.map(row => row.id))
  const matches = operation.selected.map(index => {
    const row = operation.preview.rows[index]
    return ledger.filter(saved => !oldIds.has(saved.id) &&
      saved.account === row.account && saved.source_row === row.source_row &&
      saved.date === row.date && saved.description === row.description &&
      saved.amount_cents === row.amount_cents)
  })
  const exact = matches.every(rows => rows.length === 1) &&
    new Set(matches.flat().map(row => row.import_id)).size === 1 &&
    new Set(matches.flat().map(row => row.id)).size === operation.selected.length
  return exact
    ? "Current ledger contains a single matching batch for every selected source row. This does not prove which tab imported it."
    : "Current ledger does not uniquely verify every selected source row. Another tab may have finalized different selections; do not assume your selections were saved."
}
