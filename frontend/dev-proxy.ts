import type { Plugin } from "vite"

const devPort = 43118

export function validatedApiOrigin(value = process.env.MONEY_API_ORIGIN): string | undefined {
  if (!value) return undefined
  try {
    const parsed = new URL(value)
    if (
      parsed.protocol !== "http:" ||
      parsed.hostname !== "127.0.0.1" ||
      !parsed.port ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) return undefined
    return parsed.origin
  } catch {
    return undefined
  }
}

export function localApiProxy(): Plugin {
  const target = validatedApiOrigin()
  return {
    name: "money-local-api-proxy",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!request.url?.startsWith("/api/")) return next()
        const origin = `http://127.0.0.1:${devPort}`
        const host = request.headers.host
        const method = request.method
        const incomingOrigin = request.headers.origin
        if (
          !target ||
          host !== `127.0.0.1:${devPort}` ||
          request.headers["sec-fetch-site"] === "cross-site" ||
          !["GET", "POST"].includes(method ?? "") ||
          (incomingOrigin !== undefined && incomingOrigin !== origin) ||
          (method === "POST" &&
            (incomingOrigin !== origin ||
              request.headers["content-type"] !== "application/json"))
        ) {
          response.statusCode = target ? 403 : 503
          response.setHeader("Content-Type", "application/json; charset=utf-8")
          response.end(JSON.stringify({
            error: target
              ? "Local same-origin API request required."
              : "Set MONEY_API_ORIGIN to an explicit loopback Python server origin.",
          }))
          return
        }
        next()
      })
    },
    configurePreviewServer(server) {
      // Run before Vite's proxy/SPA fallback, even if MONEY_API_ORIGIN is set.
      server.middlewares.use((request, response, next) => {
        if (!request.url?.startsWith("/api/")) return next()
        response.statusCode = 503
        response.setHeader("Content-Type", "application/json; charset=utf-8")
        response.setHeader("Cache-Control", "no-store")
        response.end(JSON.stringify({ code: "STATIC_PREVIEW", error: "Static preview has no backend connected." }))
      })
    },
    config() {
      if (!target) return {}
      return {
        server: { proxy: { "/api": {
          target,
          changeOrigin: true,
          headers: { Origin: target },
          configure(proxy) {
            proxy.on("proxyReq", (proxyRequest, request) => {
              // The middleware above validates the browser origin before this rewrite.
              proxyRequest.setHeader("Host", new URL(target).host)
              if (request.headers.host !== `127.0.0.1:${devPort}`) {
                proxyRequest.destroy(new Error("Invalid local development Host"))
              }
            })
            proxy.on("error", (_error, _request, response) => {
              if (!("writeHead" in response) || response.headersSent) return
              response.writeHead(502, { "Content-Type": "application/json; charset=utf-8" })
              response.end(JSON.stringify({ error: "Local API unavailable." }))
            })
          },
        } } },
      }
    },
  }
}
