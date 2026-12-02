import { useEffect, useRef, useState } from "react"
import { createApiClient } from "@/lib/api/client"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import type { Transaction, TransactionSource } from "@/lib/api/ledger"

const api = createApiClient()

type SourceState =
  | { status: "idle" | "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; source: Omit<TransactionSource, "transaction_id"> }

type SourceRef = Pick<Transaction, "account"> & Partial<Pick<Transaction, "id" | "import_id" | "source_row">>

export function OriginalSourceRow({ row }: { row: SourceRef }) {
  const [state, setState] = useState<SourceState>({ status: "idle" })
  const generation = useRef(0)
  useEffect(() => () => { generation.current += 1 }, [])

  async function load() {
    const request = ++generation.current
    setState({ status: "loading" })
    try {
      const result = row.id !== undefined ? await api.transactionSource(row.id)
        : row.import_id !== undefined && row.source_row !== undefined
          ? await api.importSource(row.import_id, row.source_row) : null
      if (result === null) throw new Error("A source row needs a transaction or an import row.")
      if (generation.current !== request) return
      if (result.status === "ok") {
        if (
          ("transaction_id" in result.value && result.value.transaction_id !== row.id) ||
          (row.import_id !== undefined && result.value.import_id !== row.import_id) ||
          (row.source_row !== undefined && result.value.source_row !== row.source_row) ||
          result.value.account !== row.account
        ) {
          setState({
            status: "failed",
            message: "The original source row could not be verified for this transaction.",
          })
          return
        }
        setState({ status: "ready", source: result.value })
      } else {
        setState({
          status: "failed",
          message: result.status === "aborted"
            ? "Loading the original source row was interrupted."
            : result.message,
        })
      }
    } catch {
      if (generation.current === request) {
        setState({ status: "failed", message: "Could not load the original source row." })
      }
    }
  }

  return (
    <details className="min-w-0" onToggle={(event) => {
      if (event.currentTarget.open && state.status === "idle") void load()
    }}>
      <summary className="min-h-11 w-fit cursor-pointer rounded-sm py-3 text-sm focus-visible:outline-2 focus-visible:outline-ring">Original source row</summary>
      {state.status === "loading" && <p role="status">Loading original source row…</p>}
      {state.status === "failed" && (
        <div className="space-y-2">
          <p role="alert">{state.message}</p>
           <button type="button" className="min-h-11 rounded-sm px-2 underline focus-visible:outline-2 focus-visible:outline-ring" onClick={() => void load()}>Retry</button>
        </div>
      )}
      {state.status === "ready" && (
        <div className="min-w-0 space-y-3 text-sm">
          <p>Unchanged original cells · import {state.source.import_id} · row {state.source.source_row}</p>
          <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">Account: {state.source.account}</p>
          <ScrollRegion label="Unchanged original source cells" reserve={80}><dl className="min-w-0 space-y-3">
            {state.source.headers.map((header, index) => (
              <div key={index} className="min-w-0">
                <dt className="whitespace-pre-wrap break-words font-medium [overflow-wrap:anywhere]">{header}</dt>
                <dd className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{state.source.values[index]}</dd>
              </div>
            ))}
          </dl></ScrollRegion>
          <h4 className="font-medium">Import mapping</h4>
          <ScrollRegion label="Original import mapping" reserve={80}><dl className="min-w-0 space-y-3">
            {Object.entries(state.source.mapping).map(([name, value]) => (
              <div key={name} className="min-w-0">
                <dt className="whitespace-pre-wrap break-words font-medium [overflow-wrap:anywhere]">{name}</dt>
                <dd className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{typeof value === "string" ? value : JSON.stringify(value)}</dd>
              </div>
            ))}
          </dl></ScrollRegion>
        </div>
      )}
    </details>
  )
}
