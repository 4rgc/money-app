import { useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import { ruleLifecycleStore as store } from "./lifecycle-store"

export function RuleDeletionStatus() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  if (!state.message) return null
  return <section role={state.write?.status === "uncertain" ? "alert" : "status"} aria-label="Rule deletion status" className="space-y-3 rounded-lg border p-4 [&_button]:border-foreground/60 [&_button]:focus-visible:outline-2 [&_button]:focus-visible:outline-solid [&_button]:focus-visible:outline-foreground [&_button]:focus-visible:ring-0">
    <p>{state.message}</p>
    {state.write && <p className="text-sm">Submitted {state.write.scope.rule_kind} rule {state.write.scope.rule_id}, revision {state.write.scope.revision}, {state.write.scope.source} source.</p>}
    {state.write?.status === "uncertain" && <Button className="min-h-11" variant="outline" disabled={state.checking}
      onClick={() => void store.reconcile()}>{state.checking ? "Checking exact deletion…" : "Check exact deletion operation"}</Button>}
  </section>
}
