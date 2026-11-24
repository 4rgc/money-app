import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { CategorizationGroup } from "@/lib/api/categorization"
import { ReviewDetail } from "./ReviewDetail"
import { ReviewQueue } from "./ReviewQueue"
import { NewerChoices } from "./NewerChoices"
import { needsDecision, type ReviewEdit } from "./model"
import { useCategorizationJob } from "./useCategorizationJob"
import { useReviewApproval } from "./useReviewApproval"
import { useReviewResource } from "./useReviewResource"
import { useReviewSession } from "./session"
import { useReviewFocus } from "./useReviewFocus"
import { PurchaseSaveStatus } from "./PurchaseSaveStatus"
import { usePurchaseFocus } from "./usePurchaseFocus"

export function ReviewScreen() {
  const resource = useReviewResource()
  const session = useReviewSession()
  const approval = useReviewApproval(resource)
  const jobState = useCategorizationJob(resource)
  const {
    source, setSource, filter, setFilter, offset, setOffset, groups, setGroups,
    requestedQueueKey, loadedQueueKey, total, counts, loading, error, setError,
    info, selectedId, setSelectedId, reload, key,
  } = resource
  const { job, running, startJob } = jobState
  const { pending, uncertain, submit, reconcile } = approval
  const purchaseLocked = source === "ledger" && !!resource.purchaseState.operation
  usePurchaseFocus(resource.purchaseState, key)
  const localEdits = session.edits[key] ?? {}
  const selection = session.selections[key] ?? {}
  const selectedCount = Object.keys(selection).length
  const selected = groups.find((group) => group.id === selectedId) ?? groups[0] ?? null
  const confirmWithFocus = useReviewFocus({
    key, groups, selectedId: selected?.id ?? "", loading,
    stale: loadedQueueKey !== requestedQueueKey,
    pending, uncertain, error, result: approval.result,
  })
  const confirm = (items: CategorizationGroup[]) => {
    if (pending || uncertain || purchaseLocked) return
    void confirmWithFocus(items.map(group => group.id), () => submit(items, approval))
  }
  const reconcileWithFocus = () => {
    const ids = approval.operation?.snapshot.selected.map(group => group.id) ?? []
    void confirmWithFocus(ids, reconcile)
  }
  const currentEdit: ReviewEdit = selected
    ? localEdits[selected.id] ?? {
        category: selected.proposed_category ?? "",
        kind: selected.proposed_kind ?? selected.kind ?? "",
        revision: selected.revision,
        generation: 0,
      }
    : { category: "", kind: "", revision: 0, generation: 0 }

  const editGroup = (groupId: string, patch: Partial<ReviewEdit>) => {
    const group = groups.find((candidate) => candidate.id === groupId)
    if (!group) return
    const previous = localEdits[groupId] ?? {
      category: group.proposed_category ?? "",
      kind: group.proposed_kind ?? group.kind ?? "",
      revision: group.revision,
      generation: 0,
    }
    const next = { ...previous, ...patch, generation: previous.generation + 1 }
    session.setEdit(key, groupId, next)
    if (needsDecision(source, next)) session.setSelection(key, groupId, null)
  }
  const getEdit = (group: CategorizationGroup): ReviewEdit => localEdits[group.id] ?? {
    category: group.proposed_category ?? "",
    kind: group.proposed_kind ?? group.kind ?? "",
    revision: group.revision,
    generation: 0,
  }
  const selectable = (group: CategorizationGroup) => !needsDecision(source, getEdit(group))

  const toggleSelection = (group: CategorizationGroup, checked: boolean) => {
    const current = session.selections[key] ?? {}
    if (checked && !selectable(group)) return
    if (checked && !current[group.id] && Object.keys(current).length >= 100) {
      setError("Select up to 100 groups. Confirm this batch before selecting more.")
      return
    }
    session.setSelection(key, group.id, checked ? { revision: group.revision } : null)
  }
  const selectPage = (checked: boolean) => {
    if (!checked) {
      for (const group of groups) toggleSelection(group, false)
      return
    }
    const next: Record<string, { revision: number }> = { ...selection }
    for (const group of groups) {
      if (selectable(group) && !next[group.id] && Object.keys(next).length < 100) {
        next[group.id] = { revision: group.revision }
      }
    }
    session.replaceSelections(key, next)
  }
  const rebaseConflict = (group: CategorizationGroup) => {
    const draft = localEdits[group.id]
    if (!draft || !approval.conflicts.includes(group.id)) return
    session.setEdit(key, group.id, { ...draft, revision: group.revision, generation: draft.generation + 1 })
    approval.clearConflict(group.id)
    setError("")
  }
  const selectedGroups = Object.keys(selection)
    .map((id) => session.groups[key]?.[id])
    .filter((group): group is CategorizationGroup => Boolean(group))

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="text-sm text-muted-foreground">Review proposals locally; nothing is confirmed until you choose an action.</p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Review source
            <Select value={source} onValueChange={(value) => {
              if (value !== "ledger" && value !== "samples") return
              setSource(value)
              setOffset(0)
              setGroups([])
              setSelectedId("")
              setError("")
              setFilter("all")
            }}>
              <SelectTrigger aria-label="Review source" className="w-44"><SelectValue /></SelectTrigger>
              <SelectContent><SelectGroup>
                <SelectItem value="ledger">Imported transactions</SelectItem>
                <SelectItem value="samples" disabled={!info?.sources.samples.source_hash}>
                  {info?.sources.samples.source_hash ? "Prepared samples" : "No prepared samples configured"}
                </SelectItem>
              </SelectGroup></SelectContent>
            </Select>
          </label>
          <Button onClick={startJob} disabled={running || pending || uncertain || purchaseLocked}>
            {running ? "Categorizing…" : "Run local categorization"}
          </Button>
        </div>
      </div>

      {info && <p className="text-xs text-muted-foreground">
        Local model: {info.model || "not configured"}. Running categorization is explicit. Manual review and confirmed rules remain available when the model is offline.
      </p>}
      <p className="text-xs text-muted-foreground">
        {source === "ledger"
          ? "Matching descriptions are grouped for review; one group can cover multiple transactions."
          : "Matching descriptions are grouped for review; one group can cover multiple sample rows."}
      </p>
      {job && <div role="status" className="rounded-md border p-3 text-sm">
        {job.status === "running"
          ? `Categorization ${job.completed ?? 0} of ${job.total} ${job.source === "samples" ? "sample rows" : "transactions"} processed · ${job.proposed ?? 0} groups ready · ${job.exceptions ?? 0} groups need a decision`
          : job.status === "failed"
            ? `Categorization stopped: ${(job.error || "local model unavailable").replace(/[.]+$/, "")}. ${job.completed ?? 0} of ${job.total} ${job.source === "samples" ? "sample rows" : "transactions"} processed. Existing proposals can still be reviewed.`
            : `Categorization ${job.status}. ${job.completed ?? 0} of ${job.total} ${job.source === "samples" ? "sample rows" : "transactions"} processed · ${job.proposed ?? 0} groups ready · ${job.exceptions ?? 0} groups need a decision.`}
      </div>}
      {(error || uncertain) && <Alert variant="destructive" role="alert">
        <AlertTitle>Review needs attention</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">
          <span>{error || "The confirmation outcome is unknown. Reload saved review state before continuing."}</span>
          {uncertain
            ? <Button variant="outline" disabled={approval.reconciling} onClick={reconcileWithFocus}>Reload saved state</Button>
            : <Button variant="outline" onClick={reload}>Retry loading</Button>}
        </AlertDescription>
      </Alert>}
      {approval.result && <Alert><AlertTitle>Confirmation complete</AlertTitle>
        <AlertDescription>{approval.result}</AlertDescription></Alert>}
      {source === "ledger" && <PurchaseSaveStatus onReload={reload} />}

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(16rem,0.82fr)_minmax(0,1.18fr)]">
        <ReviewQueue
          groups={groups} total={total} counts={counts} loading={loading} source={source}
          filter={filter} offset={offset} selectedId={selected?.id ?? ""} selection={selection}
          selectedCount={selectedCount} pending={pending || purchaseLocked} uncertain={uncertain}
          stale={loadedQueueKey !== requestedQueueKey} getEdit={getEdit} selectable={selectable}
          onFilter={(value) => { setFilter(value); setOffset(0) }} onOffset={setOffset}
          onSelectPage={selectPage} onToggle={toggleSelection} onChoose={(group) => setSelectedId(group.id)}
          onEdit={(group, patch) => editGroup(group.id, patch)}
          onConfirm={(group) => { setSelectedId(group.id); confirm([group]) }}
        />
        <ReviewDetail
          selected={selected} source={source} edit={currentEdit}
          learn={approval.learn} branches={approval.branches} rememberExact={approval.rememberExact}
          pending={pending} uncertain={uncertain} purchaseLocked={purchaseLocked} selectedCount={selectedCount}
          selectedGroupsAvailable={selectedGroups.length === selectedCount} conflicts={approval.conflicts}
          onEdit={(patch) => selected && editGroup(selected.id, patch)}
          onLearn={approval.setLearn} onBranches={approval.setBranches}
          onRemember={approval.setRememberExact} onRebase={rebaseConflict}
          onConfirm={(group) => confirm([group])}
          onConfirmSelected={() => confirm(selectedGroups)} onReload={reload}
        />
      </div>
      <NewerChoices source={source} choices={session.newerChoices[key] ?? {}} drafts={localEdits}
        onDiscard={(id) => session.discardNewerChoice(key, id)} />
      {approval.reconciling && <span className="sr-only" role="status">Reloading saved review state…</span>}
    </div>
  )
}
