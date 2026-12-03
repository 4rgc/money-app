import { useCallback, useRef, useState } from "react"
import { createApiClient } from "@/lib/api/client"
import type { CategorizationGroup, Source } from "@/lib/api/categorization"
import type { ApprovalOperation } from "./session"
import { useReviewSession } from "./session"
import { recoverApproval } from "./recovery"
import type { ReviewInfo } from "./useReviewResource"
import { transferStore } from "./transfer-store"
import { approvalCategory, defaultReviewEdit } from "./model"

const api = createApiClient()

type Resource = {
  key: string
  source: Source
  fingerprint?: string
  offset: number
  info?: ReviewInfo
  setInfo(value: ReviewInfo): void
  setError(message: string): void
  workspaceRef: { current: string }
  loadGroups(source: Source, offset: number, info?: ReviewInfo): Promise<boolean>
}

type Consent = { learn: boolean; branches: boolean; rememberExact: boolean }

export function useReviewApproval(resource: Resource) {
  const session = useReviewSession()
  const [learnByWorkspace, setLearnByWorkspace] = useState<Record<string, boolean>>({})
  const [branchesByWorkspace, setBranchesByWorkspace] = useState<Record<string, boolean>>({})
  const [rememberByWorkspace, setRememberByWorkspace] = useState<Record<string, boolean>>({})
  const [resultByWorkspace, setResultByWorkspace] = useState<Record<string, string>>({})
  const [conflictsByWorkspace, setConflictsByWorkspace] = useState<Record<string, string[]>>({})
  const [reconciling, setReconciling] = useState(false)
  const reconcileLocks = useRef(new Set<string>())
  const { key, source, fingerprint, offset, setInfo, setError, workspaceRef, loadGroups } = resource
  const operation = session.operations[key]

  const submit = useCallback(async (items: CategorizationGroup[], consent: Consent) => {
    if (operation || items.length === 0 || items.length > 100) return
    const conflicts = conflictsByWorkspace[key] ?? []
    if (items.some((group) => conflicts.includes(group.id))) {
      setError("Review the changed proposal and explicitly rebase or discard the draft before confirming.")
      return
    }
    const drafts = session.edits[key] ?? {}
    const purchaseDrafts = source === "ledger" ? Object.values(session.purchases.getSnapshot().drafts) : []
    if (purchaseDrafts.some(draft => items.some(group => group.id === draft.groupId))) {
      setError("Save or discard the individual category choices before confirming their group.")
      return
    }
    if (items.some(group => drafts[group.id] && drafts[group.id].revision !== group.revision)) {
      setConflictsByWorkspace(previous => ({
        ...previous, [key]: [...new Set([...(previous[key] ?? []), ...items.map(group => group.id)])],
      }))
      setError("Group membership changed. Review the remaining purchases and explicitly rebase your group choices.")
      return
    }
    const touched = Object.entries(drafts).filter(([id]) => !items.some((group) => group.id === id))
    if (touched.length > 1000) {
      setError("More than 1,000 edited groups are waiting. Confirm or discard drafts before continuing.")
      return
    }
    const exclusions = [...new Map([
      ...touched.map(([id, edit]) => [id, { group_id: id, revision: edit.revision }] as const),
      ...purchaseDrafts.map(draft => [draft.groupId, {
        group_id: draft.groupId, revision: session.groups[key]?.[draft.groupId]?.revision ?? draft.revision,
      }] as const),
    ]).values()]
    const editGenerations = Object.fromEntries(items.map((group) => [group.id, drafts[group.id]?.generation ?? 0]))
    const selectionGenerations = Object.fromEntries(
      Object.entries(session.selections[key] ?? {}).map(([id, selected]) => [id, selected.generation]),
    )
    const chosen = items.map((group) => {
      const edit = drafts[group.id] ?? defaultReviewEdit(group)
      if (!drafts[group.id]) session.setEdit(key, group.id, edit)
      return {
        group_id: group.id,
        revision: edit.revision,
        ...(source === "ledger" ? { kind: edit.kind } : {}),
        category: source === "ledger" ? approvalCategory(edit.kind, edit.category) : edit.category || null,
      }
    })
    if (chosen.some((item) => source === "samples"
      ? !item.category
      : !item.kind || item.kind === "unreviewed" || (["expense", "transfer"].includes(String(item.kind)) && !item.category))) {
      setError("Resolve the transaction type and required category before confirming.")
      return
    }
    const snapshot: ApprovalOperation = {
      source,
      ...(source === "samples" && fingerprint ? { fingerprint } : {}),
      selected: chosen.map((choice, index) => ({
        id: choice.group_id,
        revision: choice.revision,
        description: items[index].description,
        kind: choice.kind ?? "",
        category: choice.category ?? "",
      })),
      editGenerations,
      selectionGenerations,
    }
    if (!session.startOperation(key, snapshot)) {
      setError(source === "ledger"
        ? "Another ledger write is in progress or unresolved. Finish or reload its saved state before confirming another group."
        : "Another review confirmation is already active. Wait for it to finish before confirming another group.")
      return
    }
    const capturedKey = key
    const fresh = await api.categorizationInfo()
    if (!fresh || fresh.status !== "ok") {
      if (workspaceRef.current === capturedKey) {
        setError(fresh?.status === "failed" ? fresh.message : "Could not verify the current source.")
      }
      session.finishOperation(capturedKey)
      return
    }
    if (source === "samples" && fresh.value.sources.samples.source_hash !== fingerprint) {
      if (workspaceRef.current === capturedKey) {
        setInfo(fresh.value)
        setError("Prepared samples changed. Reload the current review before confirming.")
      }
      session.finishOperation(capturedKey)
      return
    }
    if (workspaceRef.current === capturedKey) setError("")
    setResultByWorkspace((previous) => ({ ...previous, [capturedKey]: "" }))
    const response = await api.approveCategorization({
      source,
      selections: chosen,
      remember_exact: source === "ledger" && consent.rememberExact,
      learn: consent.learn,
      match_scope: consent.branches ? "branches" : "exact",
      exclude_groups: exclusions,
    }, fingerprint)
    if (response.status === "ok") {
      session.finishOperation(capturedKey)
      const resolved = new Set([...response.value.confirmed_group_ids, ...response.value.auto_applied_group_ids])
      session.removeResolved(capturedKey, resolved, editGenerations, selectionGenerations, snapshot, "saved")
      if (workspaceRef.current === capturedKey) {
        setResultByWorkspace((previous) => ({
          ...previous,
          [capturedKey]: `${response.value.approved} directly confirmed; ${response.value.auto_applied} matching groups automatically applied. ${response.value.transfer_pairings?.length ?? 0} Transfer pair${response.value.transfer_pairings?.length === 1 ? "" : "s"} formed. ${response.value.remaining_pending} remain pending.`,
        }))
        if (source === "ledger" && chosen.some(item => item.kind === "transfer")) void transferStore.load()
        if (source === "ledger" && typeof window !== "undefined")
          window.dispatchEvent(new Event("ledger-transactions-updated"))
        setRememberByWorkspace((previous) => ({ ...previous, [capturedKey]: false }))
        const latest = await api.categorizationInfo()
        if (workspaceRef.current !== capturedKey) return
        if (latest.status === "ok" && (source !== "samples" || latest.value.sources.samples.source_hash === fingerprint)) {
          setInfo(latest.value)
          if (workspaceRef.current === capturedKey) await loadGroups(source, offset, latest.value)
        } else if (latest.status === "ok" && workspaceRef.current === capturedKey) {
          setInfo(latest.value)
          setError("The sample source changed after the confirmation. The server rejected stale scope; reload before continuing.")
        }
      }
    } else if (response.status === "uncertain") {
      session.markUncertain(capturedKey)
      if (workspaceRef.current === capturedKey) {
        setError("The confirmation outcome is unknown. Reload saved review state to reconcile; it will not be submitted again automatically.")
      }
    } else {
      session.finishOperation(capturedKey)
      if (workspaceRef.current === capturedKey) {
        if (response.status === "conflict") {
          setConflictsByWorkspace((previous) => ({
            ...previous,
            [capturedKey]: [...new Set([...(previous[capturedKey] ?? []), ...items.map((group) => group.id)])],
          }))
        }
        setError(response.status === "aborted" ? "The request was stopped before it completed." : response.message)
      }
    }
  }, [conflictsByWorkspace, fingerprint, key, loadGroups, offset, operation, session, setError, setInfo, source, workspaceRef])

  const reconcile = useCallback(async () => {
    const currentOperation = session.operations[key]
    if (!currentOperation || currentOperation.status !== "uncertain" || reconcileLocks.current.has(key)) return
    reconcileLocks.current.add(key)
    setReconciling(true)
    setError("")
    const capturedKey = key
    const captured = currentOperation.snapshot
    try {
      const latest = await api.categorizationInfo()
      if (latest.status !== "ok") throw new Error("Could not reload saved state. The confirmation is still unresolved.")
      const currentHash = latest.value.sources.samples.source_hash ?? undefined
      if (captured.source === "samples" && currentHash !== captured.fingerprint) {
        throw new Error("Prepared sample source changed. The confirmation remains unresolved; no request was replayed.")
      }
      if (workspaceRef.current !== capturedKey) return
      const recovery = await recoverApproval(captured, async (readSource, pageOffset, hash) => {
        const page = await api.categorizationGroups(readSource, "all", pageOffset, 100, hash)
        return page.status === "ok"
          ? { status: "ok" as const, value: page.value }
          : { status: page.status, message: page.status === "aborted" ? "Request aborted." : page.message }
      })
      if (workspaceRef.current !== capturedKey ||
          session.operations[capturedKey]?.snapshot !== captured) return
      if (recovery.status !== "reviewed") {
        throw new Error(`${recovery.reason} The outcome remains unknown; do not confirm again.`)
      }
      session.removeResolved(
        capturedKey,
        new Set(captured.selected.map(({ id }) => id)),
        captured.editGenerations,
        captured.selectionGenerations,
        captured,
        "reviewed",
      )
      session.finishOperation(capturedKey)
      setInfo(latest.value)
      setResultByWorkspace((previous) => ({
        ...previous,
        [capturedKey]: "Groups are already reviewed. Loaded current saved state; the original request was not replayed.",
      }))
      setError("")
      await loadGroups(captured.source, 0, latest.value)
    } catch (cause) {
      if (workspaceRef.current === capturedKey) {
        setError(cause instanceof Error ? cause.message : "Saved state could not be reconciled.")
      }
    } finally {
      reconcileLocks.current.delete(capturedKey)
      setReconciling(reconcileLocks.current.size > 0)
    }
  }, [key, loadGroups, session, setError, setInfo, workspaceRef])

  return {
    submit, reconcile, reconciling,
    operation,
    pending: operation?.status === "pending",
    uncertain: operation?.status === "uncertain",
    learn: learnByWorkspace[key] ?? true,
    branches: branchesByWorkspace[key] ?? false,
    rememberExact: rememberByWorkspace[key] ?? false,
    setLearn: (value: boolean) => setLearnByWorkspace((previous) => ({ ...previous, [key]: value })),
    setBranches: (value: boolean) => setBranchesByWorkspace((previous) => ({ ...previous, [key]: value })),
    setRememberExact: (value: boolean) => setRememberByWorkspace((previous) => ({ ...previous, [key]: value })),
    result: resultByWorkspace[key] ?? "",
    conflicts: [...new Set([
      ...(conflictsByWorkspace[key] ?? []),
      ...Object.entries(session.edits[key] ?? {}).filter(([id, edit]) =>
        session.groups[key]?.[id] && session.groups[key][id].revision !== edit.revision).map(([id]) => id),
    ])],
    clearConflict(groupId: string) {
      setConflictsByWorkspace((previous) => ({
        ...previous,
        [key]: (previous[key] ?? []).filter((id) => id !== groupId),
      }))
    },
  }
}
