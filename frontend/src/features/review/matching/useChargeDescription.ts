import { useEffect, useState } from "react"
import { createApiClient } from "@/lib/api/client"
import type { Charge } from "@/lib/api/currency-matching"

const api = createApiClient()
const reads = new Map<string, Promise<string | null>>()

function describedBy(mapping: Record<string, unknown>) {
  return typeof mapping.description === "string" ? mapping.description : null
}

function read(importId: number, sourceRow: number): Promise<string | null> {
  const key = `${importId}:${sourceRow}`
  const known = reads.get(key)
  if (known) return known
  const next = api.importSource(importId, sourceRow).then(result => {
    if (result.status !== "ok") { reads.delete(key); return null }
    const column = describedBy(result.value.mapping)
    const index = column === null ? -1 : result.value.headers.indexOf(column)
    return index >= 0 ? result.value.values[index] || null : null
  }).catch(() => { reads.delete(key); return null })
  reads.set(key, next)
  return next
}

/** Native-account charges carry no description in the candidate list; the original row has it. */
export function useChargeDescription(charge: Pick<Charge, "description" | "import_id" | "source_row">): string | null {
  const [fetched, setFetched] = useState<{ key: string; text: string | null }>({ key: "", text: null })
  const key = charge.import_id !== null && charge.source_row !== null ? `${charge.import_id}:${charge.source_row}` : ""
  const need = charge.description === null && key !== ""
  useEffect(() => {
    if (!need || charge.import_id === null || charge.source_row === null) return
    let active = true
    void read(charge.import_id, charge.source_row).then(text => { if (active) setFetched({ key, text }) })
    return () => { active = false }
  }, [need, key, charge.import_id, charge.source_row])
  return charge.description ?? (fetched.key === key ? fetched.text : null)
}
