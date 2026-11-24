import type { ApiResult } from "../api/transport.ts"

export type WriteResult<T> =
  | { status: "saved"; value: T }
  | { status: "conflict"; message: string }
  | { status: "rejected"; message: string }
  | { status: "uncertain"; message: string }

export type ReconcileResult<T> =
  | { status: "confirmed"; value: T }
  | { status: "not-applied" }
  | { status: "ambiguous" }

export function writeResultFromApi<T>(result: ApiResult<T>): WriteResult<T> {
  if (result.status === "ok") return { status: "saved", value: result.value }
  if (result.status === "conflict") {
    return { status: "conflict", message: result.message }
  }
  if (result.status === "rejected") {
    return { status: "rejected", message: result.message }
  }
  return {
    status: "uncertain",
    message:
      result.status === "uncertain"
        ? result.message
        : "The write outcome could not be verified.",
  }
}

export type DraftSnapshot<T> = {
  contextKey: string
  identity: string
  revision: number
  baseline: T
  value: T
  generation: number
  status: "editing" | "saving" | "conflict" | "uncertain" | "saved-needs-reload"
  message: string | null
}

export function createDraftController<T>() {
  const drafts = new Map<string, DraftSnapshot<T>>()
  const pending = new Map<string, Promise<WriteResult<T>>>()
  const uncertainWrites = new Map<
    string,
    { revision: number; generation: number; submittedValue: T }
  >()
  const pendingRevisions = new Map<string, number>()
  const keyOf = (scope: string, identity: string) => `${scope}\u0000${identity}`

  return {
    get(contextKey: string, identity: string, revision: number) {
      const draft = drafts.get(keyOf(contextKey, identity))
      return draft?.revision === revision ? draft : null
    },
    edit(
      contextKey: string,
      identity: string,
      revision: number,
      baseline: T,
      value: T
    ) {
      const key = keyOf(contextKey, identity)
      const current = drafts.get(key)
      const pendingRevision = pendingRevisions.get(key)
      if (pendingRevision !== undefined && pendingRevision !== revision)
        return false
      if (uncertainWrites.has(key) || current?.status === "saved-needs-reload")
        return false
      if (current?.status === "conflict") return false
      if (
        current &&
        current.revision !== revision &&
        current.status !== "editing"
      )
        return false
      drafts.set(key, {
        contextKey,
        identity,
        revision,
        baseline: current?.baseline ?? baseline,
        value,
        generation: (current?.generation ?? 0) + 1,
        status: "editing",
        message: null,
      })
      return true
    },
    save(
      contextKey: string,
      identity: string,
      revision: number,
      write: (value: T, baseline: T) => Promise<WriteResult<T>>
    ): Promise<WriteResult<T>> {
      const key = keyOf(contextKey, identity)
      const existing = pending.get(key)
      if (existing) {
        return pendingRevisions.get(key) === revision
          ? existing
          : Promise.resolve({
              status: "rejected",
              message: "A write for this record is already pending.",
            })
      }
      const draft = drafts.get(key)
      if (!draft || draft.revision !== revision || draft.status !== "editing") {
        return Promise.resolve({
          status: "rejected",
          message: "There is no editable draft.",
        })
      }
      const submittedGeneration = draft.generation
      const submittedValue = draft.value
      const submittedBaseline = draft.baseline
      const submitted = {
        revision,
        generation: submittedGeneration,
        submittedValue,
      }
      drafts.set(key, { ...draft, status: "saving", message: null })
      const operation = Promise.resolve()
        .then(() => write(submittedValue, submittedBaseline))
        .then((result) => {
          const current = drafts.get(key)
          if (!current) return result
          if (result.status === "saved") {
            if (current.generation === submittedGeneration) {
              drafts.delete(key)
            } else {
              drafts.set(key, {
                ...current,
                baseline: submittedValue,
                status: "saved-needs-reload",
                message:
                  "The earlier edit saved. Reload the baseline before saving newer edits.",
              })
            }
          } else if (result.status === "conflict") {
            drafts.set(key, {
              ...current,
              status: "conflict",
              message: result.message,
            })
          } else if (result.status === "uncertain") {
            uncertainWrites.set(key, submitted)
            drafts.set(key, {
              ...current,
              status: "uncertain",
              message: result.message,
            })
          } else {
            drafts.set(key, {
              ...current,
              status: "editing",
              message: result.message,
            })
          }
          return result
        })
        .catch(() => {
          const current = drafts.get(key)
          if (current) uncertainWrites.set(key, submitted)
          if (current)
            drafts.set(key, {
              ...current,
              status: "uncertain",
              message:
                "The write outcome is unknown. Reload and reconcile before retrying.",
            })
          return {
            status: "uncertain",
            message: "The write outcome is unknown.",
          } as const
        })
        .finally(() => {
          pending.delete(key)
          pendingRevisions.delete(key)
        })
      pending.set(key, operation)
      pendingRevisions.set(key, revision)
      return operation
    },
    async reconcile(
      contextKey: string,
      identity: string,
      revision: number,
      read: () => Promise<ReconcileResult<T>>
    ): Promise<ReconcileResult<T>> {
      const key = keyOf(contextKey, identity)
      const submitted = uncertainWrites.get(key)
      const draft = drafts.get(key)
      if (
        !draft ||
        draft.status !== "uncertain" ||
        !submitted ||
        submitted.revision !== revision
      )
        return { status: "ambiguous" }
      let result: ReconcileResult<T>
      try {
        result = await read()
      } catch {
        return { status: "ambiguous" }
      }
      const current = drafts.get(key)
      if (
        !current ||
        current.generation !== draft.generation ||
        current.status !== "uncertain"
      ) {
        return { status: "ambiguous" }
      }
      if (result.status === "confirmed") {
        uncertainWrites.delete(key)
        if (current.generation === submitted.generation) {
          drafts.delete(key)
        } else {
          drafts.set(key, {
            ...current,
            revision: submitted.revision,
            baseline: submitted.submittedValue,
            status: "saved-needs-reload",
            message:
              "The earlier edit saved. Reload the baseline before saving newer edits.",
          })
        }
      } else if (result.status === "not-applied") {
        uncertainWrites.delete(key)
        drafts.set(key, { ...current, status: "editing", message: null })
      }
      return result
    },
    discard(contextKey: string, identity: string, revision: number) {
      const key = keyOf(contextKey, identity)
      if (
        pending.has(key) ||
        uncertainWrites.has(key) ||
        drafts.get(key)?.revision !== revision
      )
        return false
      return drafts.delete(key)
    },
    reloadBaseline(
      contextKey: string,
      identity: string,
      revision: number,
      newRevision: number,
      baseline: T
    ) {
      const key = keyOf(contextKey, identity)
      const current = drafts.get(key)
      if (
        !current ||
        current.revision !== revision ||
        pending.has(key) ||
        uncertainWrites.has(key) ||
        !["conflict", "saved-needs-reload"].includes(current.status)
      )
        return false
      drafts.set(key, {
        ...current,
        revision: newRevision,
        baseline,
        generation: current.generation + 1,
        status: "editing",
        message: null,
      })
      return true
    },
    clearContext(contextKey: string) {
      for (const [key, value] of drafts) {
        if (
          value.contextKey === contextKey &&
          !pending.has(key) &&
          !uncertainWrites.has(key)
        )
          drafts.delete(key)
      }
    },
  }
}
