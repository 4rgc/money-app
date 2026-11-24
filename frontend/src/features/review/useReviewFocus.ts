import { useCallback, useEffect, useLayoutEffect, useRef } from "react"
import type { CategorizationGroup } from "@/lib/api/categorization"

type QueueState = {
  key: string
  groups: CategorizationGroup[]
  selectedId: string
  loading: boolean
  stale: boolean
  pending: boolean
  uncertain: boolean
  error: string
  result: string
}

type FocusRequest = {
  key: string
  submittedIds: Set<string>
  visibleSubmittedIds: string[]
  originalControl: Element | null
  originalGroups: CategorizationGroup[]
  settled: boolean
}

/**
 * Focus follows an explicit confirmation, never merely a queue refresh.
 * Mutation and reconciliation authority remain in useReviewApproval.
 */
export function useReviewFocus(queue: QueueState) {
  const current = useRef<QueueState | null>(null)
  const request = useRef<FocusRequest | null>(null)

  const restore = useCallback(() => {
    const captured = request.current
    const latest = current.current
    if (!captured || !latest) return
    if (captured.key !== latest.key) {
      request.current = null
      return
    }
    if (!captured.settled || latest.pending) return
    if (latest.uncertain || latest.error) {
      request.current = null
      return
    }
    // submit/reconcile await their refresh. Also require the new snapshot to
    // have committed: pending can clear before the queue request even starts.
    if (latest.loading || latest.stale || !latest.result ||
        latest.groups === captured.originalGroups) return
    const remaining = new Set(latest.groups.map(group => group.id))
    if (!captured.visibleSubmittedIds.some(id => !remaining.has(id))) {
      request.current = null
      return
    }

    const active = document.activeElement
    const anotherControl = active && active !== document.body &&
      active !== document.documentElement && active !== captured.originalControl &&
      active.isConnected
    request.current = null
    if (anotherControl) return

    const selected = latest.groups.find(group => group.id === latest.selectedId) ?? latest.groups[0]
    const target = selected
      ? document.getElementById(`review-group-${selected.id}`)
      : document.getElementById("review-queue-heading")
    target?.focus()
  }, [])

  useLayoutEffect(() => {
    current.current = queue
    restore()
  }, [queue, restore])

  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      const captured = request.current
      const target = event.target
      if (captured && target instanceof Element && target.isConnected &&
          target !== captured.originalControl && target !== document.body &&
          target !== document.documentElement) {
        // Remember deliberate movement even if that new control later vanishes.
        request.current = null
      }
    }
    const cancel = () => { request.current = null }
    document.addEventListener("focusin", onFocus)
    window.addEventListener("hashchange", cancel)
    return () => {
      cancel()
      current.current = null
      document.removeEventListener("focusin", onFocus)
      window.removeEventListener("hashchange", cancel)
    }
  }, [])

  return useCallback(async (submittedIds: string[], action: () => Promise<void>) => {
    const latest = current.current
    if (!latest) return
    const ids = new Set(submittedIds)
    const captured: FocusRequest = {
      key: latest.key,
      submittedIds: ids,
      visibleSubmittedIds: latest.groups.filter(group => ids.has(group.id)).map(group => group.id),
      originalControl: document.activeElement,
      originalGroups: latest.groups,
      settled: false,
    }
    request.current = captured
    try {
      await action()
      if (request.current !== captured) return
      captured.settled = true
      restore()
    } catch {
      // Focus is not recovery authority and cannot treat a throw as success.
      if (request.current === captured) request.current = null
    }
  }, [restore])
}
