import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { Candidates } from "./Candidates"
import type { State } from "./model"
import type { MerchantReviewSession } from "./session-store"

export const selectClass = "h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"

export function GroupEditor({ state, session }: { state: State; session: MerchantReviewSession }) {
  const group = state.groups.find(group => group.id === state.selected)
  if (!group) return null
  const draft = session.draft()
  const locked = !!state.write || state.loading
  const acknowledged = !group.confirmed_occurrences || draft.acknowledged
  const groups = state.options?.merchant_groups ?? state.info?.merchant_groups ?? []
  return <article aria-label={`Review ${group.description}`} className="min-w-0 space-y-5 rounded-xl border bg-card p-4 [overflow-wrap:anywhere]">
    <header className="space-y-2">
      <h2 className="text-lg font-semibold">{group.description}</h2>
      <Badge variant="secondary">Status: {group.status}</Badge>
      <p className="text-sm">{group.country} · {group.location || "Location unavailable"} · {group.occurrences} occurrence(s)</p>
      {group.merchant_name && <p>Current merchant: {group.merchant_name}</p>}
      {group.merchant_group_display_name && <p>Current evaluation identity: {group.merchant_group_display_name}</p>}
    </header>
    <details className="text-sm">
      <summary className="cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-ring">Source evidence and provenance</summary>
      <ScrollRegion label="Source evidence and provenance rows" reserve={80}><ul className="mt-2 space-y-1">{group.evidence.map(evidence => <li key={evidence.evidence_id}>
        {evidence.evidence_id} · {evidence.source_file || "Source file unavailable"} · row {evidence.source_row}
      </li>)}</ul></ScrollRegion>
      {group.occurrences > group.evidence.length && <p>Showing {group.evidence.length} source references; group contains {group.occurrences} rows.</p>}
      <p>Group revision: {group.revision}</p>
    </details>
    <Candidates state={state} draft={draft} session={session} locked={locked} />
    <label className="grid gap-1 text-sm">Existing evaluation group (optional)
      <select className={selectClass} disabled={locked} value={draft.evaluationGroup}
        onChange={event => session.edit({ evaluationGroup: event.target.value })}>
        <option value="">No existing evaluation group</option>
        {groups.map(item => <option key={item.id} value={item.id}>{item.display_name || "Saved identity (name unavailable)"}</option>)}
      </select>
      <span className="text-muted-foreground">Only group indexed aliases or branches you know share one merchant. This does not infer a brand or confirm an exact branch.</span>
    </label>
      <ScrollRegion label="Known merchant choices" reserve={80} className="border-t pt-4">
      <fieldset disabled={locked} className="min-w-0 space-y-3">
      <legend className="font-medium">Correct merchant not listed</legend>
      <label className="grid gap-1 text-sm">Known merchant name
        <Input maxLength={200} value={draft.name} onChange={event => session.edit({ name: event.target.value })} />
      </label>
      <label className="grid gap-1 text-sm">Reuse existing saved merchant identity
        <select className={selectClass} value={draft.knownGroup}
          onChange={event => session.edit({ knownGroup: event.target.value })}>
          <option value="">Enter a merchant name or choose a saved identity</option>
          {groups.map(item => <option key={item.id} value={item.id}>{item.display_name || "Saved identity (name unavailable)"}</option>)}
        </select>
      </label>
      <p className="text-sm text-muted-foreground">A known name or saved identity is not retrieval gold. Only explicit confirmation of an exact local-index candidate creates gold. When reusing a linked identity, enter the known name too.</p>
      </fieldset>
      </ScrollRegion>
    {group.confirmed_occurrences > 0 && <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p>{group.confirmed_occurrences} of {group.occurrences} evidence rows already have confirmed labels. Every decision below changes or removes those labels.</p>
      <label className="flex items-start gap-2">
        <input type="checkbox" disabled={locked} checked={draft.acknowledged}
          className="mt-1 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
          onChange={event => session.edit({ acknowledged: event.target.checked })} />
        Acknowledge changing or removing prior labels for {group.confirmed_occurrences} evidence rows
      </label>
    </div>}
    <div className="flex flex-col items-stretch gap-2">
      <Button className="h-auto min-h-10 whitespace-normal" disabled={locked || !acknowledged || !draft.candidate || !state.options || state.optionsLoading}
        onClick={() => void session.decide("confirm_candidate")}>Confirm selected merchant/location</Button>
      <Button variant="outline" className="h-auto min-h-10 whitespace-normal" disabled={locked || state.optionsLoading || !acknowledged || (!draft.name.trim() && !draft.knownGroup)}
        onClick={() => void session.decide("missing_merchant")}>Save known merchant name (not retrieval gold)</Button>
      <Button variant="outline" className="h-auto min-h-10 whitespace-normal" disabled={locked || state.optionsLoading || !acknowledged}
        onClick={() => void session.decide("uncertain")}>I’m not sure — skip this group</Button>
    </div>
  </article>
}
