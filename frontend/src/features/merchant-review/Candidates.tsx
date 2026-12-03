import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import type { Draft, State } from "./model"
import type { MerchantReviewSession } from "./session-store"

export function Candidates({ state, draft, session, locked }: {
  state: State; draft: Draft; session: MerchantReviewSession; locked: boolean
}) {
  return <section className="space-y-3" aria-label="Local index candidates">
    <h3 className="font-medium">Exact merchant/location</h3>
    <label className="grid gap-1 text-sm">
      Search local merchant names
      <Input value={draft.search} maxLength={200} disabled={locked}
        onChange={event => session.edit({ search: event.target.value })} />
    </label>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={locked || !draft.search.trim()}
        onClick={() => void session.loadOptions()}>Search local index</Button>
      <Button variant="outline" disabled={locked} onClick={() => {
        session.edit({ search: "" }); void session.loadOptions("")
      }}>Initial suggestions</Button>
    </div>
    {state.optionsLoading && <p role="status">Loading local merchant suggestions…</p>}
    {!state.options && !state.optionsLoading && <p className="text-sm text-muted-foreground">
      Suggestions load only on request. Nothing is preselected.
    </p>}
    {state.options && <>
      <p className="text-sm text-muted-foreground">{state.optionsSearch
        ? `Local name search: ${state.optionsSearch}` : "Initial local index suggestions"}</p>
      {!state.options.index_status.available && <p role="status">Merchant index unavailable. Save a known name unlinked or mark uncertain; no suggestions are fabricated.</p>}
      {state.options.index_status.available && state.options.candidates.length === 0 &&
        <p>No suitable suggestion. This does not establish that the merchant is absent from the full index.</p>}
      <ScrollRegion label="Exact local-index candidate choices" reserve={80}><fieldset className="min-w-0 space-y-2" disabled={locked}>
        <legend className="sr-only">Select an exact local-index candidate</legend>
        {state.options.candidates.map(candidate => <label key={candidate.id}
          className="flex min-w-0 items-start gap-3 rounded-lg border p-3 text-sm has-[:checked]:border-primary">
          <input className="mt-1 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
            type="radio" name={`candidate-${state.selected}`} value={candidate.id}
            checked={draft.candidate === candidate.id} onChange={() => session.edit({ candidate: candidate.id })} />
          <span className="min-w-0 space-y-1 break-words [overflow-wrap:anywhere]">
            <strong className="block">{candidate.canonical_name}</strong>
            {candidate.alias && <span className="block">Matched alias: {candidate.alias} {candidate.alias_type && `(${candidate.alias_type})`}</span>}
            <span className="block">{[candidate.country, candidate.locality, candidate.address_freeform].filter(Boolean).join(" · ") || "Location unavailable"}</span>
            {candidate.basic_category && <span className="block">Source business type: {candidate.basic_category} — evidence, not a spending category.</span>}
            <span className="block text-muted-foreground">Local index ID: {candidate.id}{candidate.brand_id && ` · Source brand: ${candidate.brand_id}`}</span>
            {candidate.retrieval_features && <span className="block text-muted-foreground">Retrieval evidence: {JSON.stringify(candidate.retrieval_features)}</span>}
          </span>
        </label>)}
      </fieldset></ScrollRegion>
      <details className="text-sm">
        <summary className="cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-ring">Index provenance and snapshot</summary>
        <pre className="mt-2 whitespace-pre-wrap break-all text-xs">{JSON.stringify(state.options.index_status, null, 2)}{"\n"}Snapshot: {state.options.snapshot}</pre>
      </details>
    </>}
  </section>
}
