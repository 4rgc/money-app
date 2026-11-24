export type WorkspaceContext = {
  source: "ledger" | "samples"
  sampleFingerprint?: string
  identity?: string
}

export function sampleWorkspaceContext(
  info: { sources: { samples: { source_hash?: string | null } } },
  identity?: string
): WorkspaceContext {
  const fingerprint = info.sources.samples.source_hash
  if (!fingerprint) {
    throw new Error(
      "The current sample fingerprint is unavailable; sample state is disabled."
    )
  }
  return { source: "samples", sampleFingerprint: fingerprint, identity }
}

export function workspaceKey(context: WorkspaceContext): string {
  if (context.source === "samples") {
    if (
      !context.sampleFingerprint ||
      !/^[a-f0-9]{64}$/.test(context.sampleFingerprint)
    ) {
      throw new Error(
        "A current sample fingerprint is required for sample state."
      )
    }
    return `samples:${context.sampleFingerprint}:${context.identity ?? ""}`
  }
  if (context.sampleFingerprint !== undefined) {
    throw new Error("Ledger state cannot use a sample fingerprint.")
  }
  return `ledger:${context.identity ?? ""}`
}

export type ScopedResource<T> = {
  requestedKey: string | null
  loadedKey: string | null
  workspaceKey: string | null
  value: T | null
  loading: boolean
  error: string | null
  requestId: number
}

export function createScopedResource<T>() {
  let requestId = 0
  let state: ScopedResource<T> = {
    requestedKey: null,
    loadedKey: null,
    workspaceKey: null,
    value: null,
    loading: false,
    error: null,
    requestId,
  }
  return {
    snapshot: () => state,
    async load(
      key: string,
      fetchValue: () => Promise<T>,
      workspace = key
    ): Promise<boolean> {
      const id = ++requestId
      state = {
        requestedKey: key,
        loadedKey: state.workspaceKey === workspace ? state.loadedKey : null,
        workspaceKey: workspace,
        value: state.workspaceKey === workspace ? state.value : null,
        loading: true,
        error: null,
        requestId: id,
      }
      try {
        const value = await fetchValue()
        if (requestId !== id || state.requestedKey !== key) return false
        state = {
          requestedKey: key,
          loadedKey: key,
          workspaceKey: workspace,
          value,
          loading: false,
          error: null,
          requestId: id,
        }
        return true
      } catch {
        if (requestId !== id || state.requestedKey !== key) return false
        state = {
          ...state,
          loading: false,
          error:
            "Could not refresh this data. Previously loaded data remains scoped to its original view.",
        }
        return false
      }
    },
    invalidate() {
      requestId += 1
      state = {
        requestedKey: null,
        loadedKey: null,
        workspaceKey: null,
        value: null,
        loading: false,
        error: null,
        requestId,
      }
    },
  }
}

export type Selection = { id: string; revision: number }

export function createSelectionSet(max = 100) {
  let key = ""
  const selected = new Map<string, Selection>()
  return {
    select(
      contextKey: string,
      id: string,
      revision: number,
      eligible: boolean
    ): boolean {
      if (!eligible || !id || !Number.isSafeInteger(revision) || revision < 0)
        return false
      if (key !== contextKey) {
        key = contextKey
        selected.clear()
      }
      if (!selected.has(id) && selected.size >= max) return false
      selected.set(id, { id, revision })
      return true
    },
    remove(contextKey: string, id: string) {
      if (key === contextKey) selected.delete(id)
    },
    list(contextKey: string): Selection[] {
      return key === contextKey ? [...selected.values()] : []
    },
    clear(contextKey: string) {
      if (key === contextKey) selected.clear()
    },
  }
}
