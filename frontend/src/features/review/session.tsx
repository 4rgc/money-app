import {
  createContext,
  useContext,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import type { CategorizationGroup } from "@/lib/api/categorization"
import { preserveNewerChoices, removeSubmittedGeneration } from "./session-state"
import { ReviewPurchaseStore } from "./purchase-store"
import { acquireLedgerWrite, releaseLedgerWrite } from "@/lib/state/ledger-write-lock"

type Edit = { category: string; kind: string; revision: number; generation: number; categoryExplicit?: boolean }
type Selection = Record<string, { revision: number; generation: number }>
export type ApprovalOperation = {
  source: "ledger" | "samples"
  fingerprint?: string
  selected: {
    id: string
    revision: number
    description: string
    category: string
    kind: string
  }[]
  editGenerations: Record<string, number>
  selectionGenerations: Record<string, number>
}
export type NewerChoice = {
  submitted: ApprovalOperation["selected"][number]
  outcome: "saved" | "reviewed"
}
type DraftState = {
  edits: Record<string, Record<string, Edit>>
  newerChoices: Record<string, Record<string, NewerChoice>>
}
type ReviewSession = {
  purchases: ReviewPurchaseStore
  edits: Record<string, Record<string, Edit>>
  newerChoices: Record<string, Record<string, NewerChoice>>
  selections: Record<string, Selection>
  groups: Record<string, Record<string, CategorizationGroup>>
  operations: Record<string, { status: "pending" | "uncertain"; snapshot: ApprovalOperation }>
  setEdit(scope: string, id: string, edit: Edit): void
  setSelection(scope: string, id: string, value: { revision: number } | null): void
  replaceSelections(scope: string, selection: Record<string, { revision: number }>): void
  saveGroups(scope: string, groups: CategorizationGroup[]): void
  startOperation(scope: string, snapshot: ApprovalOperation): boolean
  finishOperation(scope: string): void
  markUncertain(scope: string): void
  removeResolved(
    scope: string,
    ids: Set<string>,
    submittedEdits: Record<string, number>,
    submittedSelections: Record<string, number>,
    operation?: ApprovalOperation,
    outcome?: NewerChoice["outcome"],
  ): void
  discardNewerChoice(scope: string, id: string): void
}

const Context = createContext<ReviewSession | null>(null)

export function ReviewSessionProvider({ children }: { children: ReactNode }) {
  const [draftState, setDraftState] = useState<DraftState>({ edits: {}, newerChoices: {} })
  const [selections, setSelections] = useState<ReviewSession["selections"]>({})
  const [groups, setGroups] = useState<ReviewSession["groups"]>({})
  const [operations, setOperations] = useState<ReviewSession["operations"]>({})
  const [operationLocks] = useState(() => new Set<string>())
  const [purchases] = useState(() => new ReviewPurchaseStore(undefined, {
    acquire() {
      if (operationLocks.has("ledger")) return false
      operationLocks.add("ledger")
      return true
    },
    release() { operationLocks.delete("ledger") },
    changed(groupId) {
      setSelections(previous => {
        const next = { ...previous.ledger }; delete next[groupId]
        return { ...previous, ledger: next }
      })
      setGroups(previous => {
        const next = { ...previous.ledger }; delete next[groupId]
        return { ...previous, ledger: next }
      })
    },
  }))
  const selectionVersions = useRef<Record<string, number>>({})
  const setEdit = useCallback((scope: string, id: string, edit: Edit) => {
    setDraftState((previous) => ({
      ...previous,
      edits: { ...previous.edits, [scope]: { ...previous.edits[scope], [id]: edit } },
    }))
  }, [])
  const setSelection = useCallback((scope: string, id: string, selected: { revision: number } | null) => {
    const versionKey = `${scope}\u0000${id}`
    const generation = (selectionVersions.current[versionKey] ?? 0) + 1
    selectionVersions.current[versionKey] = generation
    setSelections((previous) => {
      const next = { ...(previous[scope] ?? {}) }
      if (selected) next[id] = { ...selected, generation }
      else delete next[id]
      return { ...previous, [scope]: next }
    })
  }, [])
  const replaceSelections = useCallback((scope: string, selection: Record<string, { revision: number }>) => {
    const next = Object.fromEntries(Object.entries(selection).map(([id, item]) => {
      const versionKey = `${scope}\u0000${id}`
      const generation = (selectionVersions.current[versionKey] ?? 0) + 1
      selectionVersions.current[versionKey] = generation
      return [id, { ...item, generation }]
    }))
    setSelections((previous) => ({ ...previous, [scope]: next }))
  }, [])
  const startOperation = useCallback((scope: string, snapshot: ApprovalOperation) => {
    if (operationLocks.has(scope) || operations[scope]) return false
    const ledgerKey = `review:${scope}`
    if (scope === "ledger" && !acquireLedgerWrite(ledgerKey)) return false
    operationLocks.add(scope)
    setOperations((previous) => ({ ...previous, [scope]: { status: "pending", snapshot } }))
    return true
  }, [operationLocks, operations])
  const finishOperation = useCallback((scope: string) => {
    operationLocks.delete(scope)
    if (scope === "ledger") releaseLedgerWrite(`review:${scope}`)
    setOperations((previous) => {
      const next = { ...previous }
      delete next[scope]
      return next
    })
  }, [operationLocks])
  const markUncertain = useCallback((scope: string) => {
    operationLocks.add(scope)
    setOperations((previous) => previous[scope]
      ? { ...previous, [scope]: { ...previous[scope], status: "uncertain" } }
      : previous)
  }, [operationLocks])
  const removeResolved = useCallback((
    scope: string,
    ids: Set<string>,
    submittedEdits: Record<string, number>,
    submittedSelections: Record<string, number>,
    operation?: ApprovalOperation,
    outcome?: NewerChoice["outcome"],
  ) => {
    setDraftState((previous) => {
      const current = previous.edits[scope] ?? {}
      const nextNewer = preserveNewerChoices(
        previous.newerChoices[scope] ?? {}, current, ids, operation, outcome,
      )
      return {
        edits: {
          ...previous.edits,
          [scope]: removeSubmittedGeneration(current, ids, submittedEdits),
        },
        newerChoices: { ...previous.newerChoices, [scope]: nextNewer },
      }
    })
    setSelections((previous) => ({
      ...previous,
      [scope]: removeSubmittedGeneration(previous[scope] ?? {}, ids, submittedSelections),
    }))
  }, [])
  const discardNewerChoice = useCallback((scope: string, id: string) => {
    setDraftState((previous) => {
      const newerChoices = { ...(previous.newerChoices[scope] ?? {}) }
      delete newerChoices[id]
      const edits = { ...(previous.edits[scope] ?? {}) }
      delete edits[id]
      return {
        edits: { ...previous.edits, [scope]: edits },
        newerChoices: { ...previous.newerChoices, [scope]: newerChoices },
      }
    })
  }, [])
  const saveGroups = useCallback((scope: string, page: CategorizationGroup[]) => {
    setGroups((previous) => ({
      ...previous,
      [scope]: {
        ...previous[scope],
        ...Object.fromEntries(page.map((group) => [group.id, group])),
      },
    }))
  }, [])
  const value = useMemo<ReviewSession>(() => ({
    purchases,
    edits: draftState.edits,
    newerChoices: draftState.newerChoices,
    selections,
    groups,
    operations,
    setEdit,
    setSelection,
    replaceSelections,
    saveGroups,
    startOperation,
    finishOperation,
    markUncertain,
    removeResolved,
    discardNewerChoice,
  }), [discardNewerChoice, draftState, finishOperation, groups, markUncertain, operations, purchases, removeResolved, replaceSelections, saveGroups, selections, setEdit, setSelection, startOperation])
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useReviewSession(): ReviewSession {
  const session = useContext(Context)
  if (!session) throw new Error("Review session provider is missing.")
  return session
}
