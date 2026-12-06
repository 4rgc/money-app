import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { createApiClient } from "@/lib/api/client"
import type { CategorizationGroup, Source } from "@/lib/api/categorization"
import { parseCategorizationInfo } from "@/lib/api/categorization"
import type { QueueFilter } from "./model"
import { useReviewSession } from "./session"

const api = createApiClient()
export type ReviewInfo = ReturnType<typeof parseCategorizationInfo>

export function useReviewResource() {
  const session = useReviewSession()
  const purchases = session.purchases
  const purchaseState = useSyncExternalStore(purchases.subscribe, purchases.getSnapshot)
  const saveGroups = session.saveGroups
  const [source, setSource] = useState<Source>("ledger")
  const [filter, setFilter] = useState<QueueFilter>("all")
  const [offset, setOffset] = useState(0)
  const [groups, setGroups] = useState<CategorizationGroup[]>([])
  const [loadedQueueKey, setLoadedQueueKey] = useState("")
  const [total, setTotal] = useState(0)
  const [counts, setCounts] = useState({ proposed: 0, exceptions: 0 })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [info, setInfo] = useState<ReviewInfo>()
  const [selectedId, setSelectedId] = useState("")
  const [reloadNonce, setReloadNonce] = useState(0)
  const loadGeneration = useRef(0)
  const infoGeneration = useRef(0)
  const infoRef = useRef(info)
  const key = source === "samples" ? `samples:${info?.sources.samples.source_hash ?? ""}` : "ledger"
  const workspaceRef = useRef(key)
  useEffect(() => { workspaceRef.current = key }, [key])
  const fingerprint = source === "samples" ? info?.sources.samples.source_hash ?? undefined : undefined

  const loadInfo = useCallback(async (): Promise<ReviewInfo | null> => {
    const generation = ++infoGeneration.current
    const response = await api.categorizationInfo()
    if (generation !== infoGeneration.current) return null
    if (response.status !== "ok") {
      throw new Error(response.status === "failed" ? response.message : "Could not load review setup.")
    }
    return response.value
  }, [])

  const loadGroups = useCallback(async (nextSource: Source, nextOffset: number, nextInfo?: ReviewInfo) => {
    const purchaseRefresh = purchases.getSnapshot().refreshToken
    const generation = ++loadGeneration.current
    setLoading(true)
    const currentInfo = nextInfo ?? infoRef.current
    const currentHash = nextSource === "samples" ? currentInfo?.sources.samples.source_hash ?? undefined : undefined
    if (nextSource === "samples" && !currentHash) {
      setGroups([])
      setTotal(0)
      setError("")
      setLoading(false)
      return false
    }
    const status = filter === "ready" ? "proposed" : filter === "exceptions" ? "exceptions" : "pending"
    const requestKey = `${nextSource}:${currentHash ?? ""}:${filter}:${nextOffset}`
    const response = await api.categorizationGroups(nextSource, status, nextOffset, 20, currentHash)
    if (generation !== loadGeneration.current) return false
    if (response.status === "ok") {
      setGroups(response.value.groups)
      setLoadedQueueKey(requestKey)
      saveGroups(nextSource === "samples" ? `samples:${currentHash ?? ""}` : "ledger", response.value.groups)
      setTotal(response.value.total)
      setCounts({ proposed: response.value.counts.proposed, exceptions: response.value.counts.exceptions })
      setOffset(nextOffset >= response.value.total && response.value.total > 0
        ? Math.floor((response.value.total - 1) / 20) * 20
        : nextOffset)
      setSelectedId((old) => response.value.groups.some((group) => group.id === old)
        ? old : response.value.groups[0]?.id ?? "")
      setError("")
      setLoading(false)
      if (nextSource === "ledger") purchases.completeRefresh(purchaseRefresh)
      return true
    }
    if (response.status !== "aborted") setError(response.message)
    setLoading(false)
    return false
  }, [filter, purchases, saveGroups])

  useEffect(() => {
    infoRef.current = info
  }, [info])

  useEffect(() => {
    let alive = true
    const refresh = async () => {
      try {
        const loaded = await loadInfo()
        if (alive && loaded) setInfo(loaded)
      } catch (cause) {
        if (alive) setError(cause instanceof Error ? cause.message : "Could not load review setup.")
      }
    }
    void refresh()
    return () => { alive = false; loadGeneration.current += 1 }
  }, [loadInfo, reloadNonce, purchaseState.refreshToken])

  useEffect(() => {
    if (!info) return
    let alive = true
    const refresh = async () => {
      await Promise.resolve()
      if (alive) await loadGroups(source, offset, info)
    }
    void refresh()
    return () => { alive = false }
  }, [info, loadGroups, offset, source])

  const requestedQueueKey = `${source}:${fingerprint ?? ""}:${filter}:${offset}`
  return {
    source, setSource, filter, setFilter, offset, setOffset, groups, setGroups,
    loadedQueueKey, requestedQueueKey, total, counts, loading, error, setError,
    info, setInfo, selectedId, setSelectedId, reload: () => setReloadNonce((value) => value + 1),
    key, fingerprint, workspaceRef, loadInfo, loadGroups, purchaseState,
  }
}
