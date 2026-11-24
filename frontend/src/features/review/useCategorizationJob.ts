import { useEffect, useRef, useState } from "react"
import { createApiClient } from "@/lib/api/client"
import type { CategorizationJob, Source } from "@/lib/api/categorization"
import type { parseCategorizationInfo } from "@/lib/api/categorization"

const api = createApiClient()
type Info = ReturnType<typeof parseCategorizationInfo>

type Resource = {
  key: string
  source: Source
  fingerprint?: string
  info?: Info
  setInfo(info: Info): void
  setError(error: string): void
  loadInfo(): Promise<Info | null>
  loadGroups(source: Source, offset: number, info?: Info): Promise<boolean>
}

export function useCategorizationJob(resource: Resource) {
  const { key, source, fingerprint, info, setInfo, setError, loadInfo, loadGroups } = resource
  const [observedJob, setJob] = useState<CategorizationJob | null>(null)
  const [starting, setStarting] = useState(false)
  const startingRef = useRef(false)
  const active = info?.active_job
  const job = active && active.id !== observedJob?.id ? active : observedJob ?? active ?? null
  const running = starting || job?.status === "running"
  const workspaceRef = useRef(key)
  useEffect(() => { workspaceRef.current = key }, [key])
  const startJob = async () => {
    if (startingRef.current || running) return
    startingRef.current = true
    const capturedKey = key
    const capturedSource = source
    const capturedFingerprint = fingerprint
    setError("")
    setStarting(true)
    try {
      const fresh = await loadInfo()
      if (!fresh || workspaceRef.current !== capturedKey) return
      if (capturedSource === "samples" && fresh.sources.samples.source_hash !== capturedFingerprint) {
        setInfo(fresh)
        setError("Prepared samples changed. Reload the sample review before running.")
        return
      }
      const started = await api.startCategorization(capturedSource, 1000, capturedFingerprint)
      if (workspaceRef.current !== capturedKey) return
      if (started.status === "ok") setJob({ ...started.value, source: capturedSource })
      else {
        setError(started.status === "uncertain"
          ? "The job start may have reached the local service. Refresh status before trying again."
          : started.status === "aborted" ? "The request was stopped before it completed." : started.message)
      }
    } catch {
      if (workspaceRef.current === capturedKey) setError("Could not verify the local categorization setup. Retry loading before running.")
    } finally {
      startingRef.current = false
      setStarting(false)
    }
  }

  const activeJobId = job?.id
  const activeJobStatus = job?.status
  useEffect(() => {
    if (!activeJobId || activeJobStatus !== "running") return
    let cancelled = false
    let polling = false
    const currentKey = key
    const poll = async () => {
      if (polling) return
      polling = true
      try {
        const response = await api.categorizationJob(activeJobId)
        if (cancelled || workspaceRef.current !== currentKey) return
        if (response.status === "ok") {
          if (response.value.status !== "running") {
            // Finish this read before changing the status that tears down polling.
            try {
              const fresh = await loadInfo()
              if (fresh && !cancelled && workspaceRef.current === currentKey &&
                  (source !== "samples" || fresh.sources.samples.source_hash === fingerprint)) {
                setInfo(fresh)
                await loadGroups(source, 0, fresh)
              }
            } catch {
              if (!cancelled && workspaceRef.current === currentKey) {
                setError("Could not refresh the completed job. Retry loading to see current proposals.")
              }
            }
          }
          if (!cancelled && workspaceRef.current === currentKey) setJob(response.value)
        } else if (response.status !== "aborted") setError(response.message)
      } finally {
        polling = false
      }
    }
    const timer = window.setInterval(() => { void poll() }, 500)
    void poll()
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [activeJobId, activeJobStatus, fingerprint, key, loadGroups, loadInfo, setError, setInfo, source])

  return { job, running, startJob: () => void startJob() }
}
