import { useEffect, useRef, useState } from "react"
import { createApiClient } from "@/lib/api/client"
import type { Summary } from "@/lib/api/ledger"

type Scope = { month: string; all: boolean }
type Loaded = { scope: Scope; summary: Summary }

export function describeScope(scope: Scope): string {
  return `${scope.month || "All dates"} · ${scope.all ? "All spending (including irregular)" : "Regular only"} · Actual`
}

export function useOverviewReport() {
  const [scope, setScope] = useState<Scope>({ month: "", all: false })
  const [revision, setRevision] = useState(0)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [settled, setSettled] = useState({ key: "", error: "" })
  const generation = useRef(0)
  const key = `${scope.month}:${scope.all}:${revision}`
  const { month, all } = scope

  useEffect(() => {
    const current = ++generation.current
    const controller = new AbortController()
    const api = createApiClient({
      fetcher: (input, options) => fetch(input, {
        ...options,
        signal: options?.signal
          ? AbortSignal.any([options.signal, controller.signal])
          : controller.signal,
      }),
    })
    const load = async () => {
      try {
        const response = await api.report(month, all)
        if (controller.signal.aborted || generation.current !== current) return
        if (response.status === "ok") {
          // Verify conservation without floating-point addition; the backend remains authoritative.
          const summary = response.value.summary
          const categoryTotal = Object.values(summary.categories).reduce((sum, cents) => sum + BigInt(cents), 0n)
          if (categoryTotal !== BigInt(summary.total_cents)) {
            setSettled({ key, error: "The local service returned inconsistent category totals." })
            return
          }
          setLoaded({ scope: { month, all }, summary })
          setSettled({ key, error: "" })
        } else {
          setSettled({ key, error: response.status === "aborted"
            ? "The report request timed out. Retry when the local service is available."
            : response.message })
        }
      } catch {
        if (!controller.signal.aborted && generation.current === current) {
          setSettled({ key, error: "Could not load the report. Check the month and retry." })
        }
      }
    }
    void load()
    return () => { controller.abort(); generation.current += 1 }
  }, [month, all, key])

  const loading = settled.key !== key
  const error = loading ? "" : settled.error
  const stale = !!loaded && (loading || !!error || loaded.scope.month !== month || loaded.scope.all !== all)
  return { scope, setScope, loaded, loading, error, stale, retry: () => setRevision((value) => value + 1) }
}
