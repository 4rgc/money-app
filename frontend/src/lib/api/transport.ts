import { safeImportError } from "./import-errors.ts"
import { workspaceIdentity } from "./workspace.ts"

export type ApiResult<T> =
  | { status: "ok"; value: T }
  | { status: "aborted" }
  | { status: "conflict"; message: string }
  | { status: "rejected"; message: string; code: number }
  | { status: "failed"; message: string; retryable: boolean }
  | { status: "uncertain"; message: string }

export type ApiTransportOptions = {
  fetcher: typeof fetch
  timeoutMs: number
}

export function createApiTransport({
  fetcher,
  timeoutMs,
}: ApiTransportOptions) {
  async function request<T>(
    method: "GET" | "POST",
    path: string,
    parse: (value: unknown) => T,
    body?: Record<string, unknown>
  ): Promise<ApiResult<T>> {
    const write = method === "POST"
    if (
      !path.startsWith("/api/") ||
      path.startsWith("//") ||
      path.includes("\\")
    ) {
      throw new Error("Unsupported local API path.")
    }
    const controller = new AbortController()
    const timeout = globalThis.setTimeout(() => controller.abort(), timeoutMs)
    let serializedBody: string | undefined
    if (write) {
      try {
        serializedBody = JSON.stringify(body ?? {})
      } catch {
        globalThis.clearTimeout(timeout)
        return {
          status: "rejected",
          message: "The request could not be prepared.",
          code: 0,
        }
      }
    }
    try {
      const response = await fetcher(path, {
        method,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
        ...(write
          ? {
              headers: { "Content-Type": "application/json",
                ...(workspaceIdentity() ? { "X-Money-Workspace": workspaceIdentity()! } : {}) },
              body: serializedBody,
            }
          : {}),
      })
      if (!response.ok) {
        if (!write && response.status === 503 &&
            response.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
          const detail: unknown = await response.json().catch(() => null)
          if (detail && typeof detail === "object" && "code" in detail && detail.code === "STATIC_PREVIEW") {
            return {
              status: "failed",
              message: "Static preview has no backend connected. Open the Python-served app or use Vite development with an explicit MONEY_API_ORIGIN.",
              retryable: false,
            }
          }
        }
        if (write && response.status === 409) {
          return {
            status: "conflict",
            message: "Saved data changed. Reload it before trying again.",
          }
        }
        if (write && [400, 403, 404, 413, 503].includes(response.status)) {
          let importMessage: string | null = null
          if (response.status === 400 && ["/api/preview", "/api/commit"].includes(path) &&
              !response.redirected && response.url &&
              new URL(response.url).origin === (globalThis.location?.origin ?? "http://127.0.0.1") &&
              response.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
            const detail: unknown = await response.json().catch(() => null)
            if (detail && typeof detail === "object" && "error" in detail)
              importMessage = safeImportError(detail.error)
          }
          return {
            status: "rejected",
            message: importMessage ?? safeMessage(response.status),
            code: response.status,
          }
        }
        if (write)
          return { status: "uncertain", message: safeMessage(response.status) }
        return {
          status: "failed",
          message: safeMessage(response.status),
          retryable: response.status >= 500,
        }
      }
      const origin = globalThis.location?.origin ?? "http://127.0.0.1"
      if (response.redirected || new URL(response.url).origin !== origin) {
        return write
          ? {
              status: "uncertain",
              message: "The write outcome could not be verified.",
            }
          : { status: "failed", message: safeMessage(502), retryable: false }
      }
      if (
        !response.headers
          .get("content-type")
          ?.toLowerCase()
          .startsWith("application/json")
      ) {
        return write
          ? {
              status: "uncertain",
              message: "The write outcome could not be verified.",
            }
          : {
              status: "failed",
              message: "The local service returned invalid data.",
              retryable: false,
            }
      }
      let decoded: unknown
      try {
        decoded = await response.json()
      } catch {
        return write
          ? {
              status: "uncertain",
              message: "The write outcome could not be verified.",
            }
          : {
              status: "failed",
              message: "The local service returned invalid data.",
              retryable: false,
            }
      }
      try {
        return { status: "ok", value: parse(decoded) }
      } catch {
        return write
          ? {
              status: "uncertain",
              message: "The write outcome could not be verified.",
            }
          : {
              status: "failed",
              message: "The local service returned invalid data.",
              retryable: false,
            }
      }
    } catch {
      if (!write && controller.signal.aborted) return { status: "aborted" }
      return write
        ? {
            status: "uncertain",
            message:
              "The write outcome could not be verified. Reload before retrying.",
          }
        : {
            status: "failed",
            message: "Could not load data from the local service.",
            retryable: true,
          }
    } finally {
      globalThis.clearTimeout(timeout)
    }
  }

  return {
    get: <T>(path: string, parse: (value: unknown) => T) =>
      request("GET", path, parse),
    post: <T>(
      path: string,
      parse: (value: unknown) => T,
      body: Record<string, unknown>
    ) => request("POST", path, parse, body),
    fetcher,
    timeoutMs,
  }
}

function safeMessage(status: number): string {
  if (status === 503) return "This local workflow is not currently available."
  if (status === 413) return "The request is too large."
  if (status === 403) return "The local service rejected this request."
  if (status === 400) return "Check the entered values and try again."
  return "The local service could not complete the request."
}
