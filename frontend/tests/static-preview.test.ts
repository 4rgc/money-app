import assert from "node:assert/strict"
import { test } from "node:test"
import { createApiTransport } from "../src/lib/api/transport.ts"

const serverText = "Fictional private server detail must not be displayed."
const unavailable = "This local workflow is not currently available."
const staticPreview =
  "Static preview has no backend connected. Open the Python-served app or use Vite development with an explicit MONEY_API_ORIGIN."

function response(body: string, status = 503, contentType = "application/json") {
  const result = new Response(body, {
    status,
    headers: { "content-type": contentType },
  })
  Object.defineProperty(result, "url", {
    value: "http://127.0.0.1/api/test",
  })
  return result
}

function stubTransport(result: Response) {
  const calls: { input: RequestInfo | URL; init?: RequestInit }[] = []
  let parseCalls = 0
  const transport = createApiTransport({
    fetcher: async (input, init) => {
      calls.push({ input, init })
      return result
    },
    timeoutMs: 1000,
  })
  const parse = (value: unknown) => {
    parseCalls += 1
    return value
  }
  return { transport, calls, parse, parseCalls: () => parseCalls }
}

test("static-preview GET gives actionable non-retryable guidance without echoing server text", async () => {
  const stub = stubTransport(
    response(JSON.stringify({ code: "STATIC_PREVIEW", error: serverText }))
  )
  const result = await stub.transport.get("/api/test", stub.parse)
  assert.deepEqual(result, {
    status: "failed",
    message: staticPreview,
    retryable: false,
  })
  assert.equal(JSON.stringify(result).includes(serverText), false)
  assert.equal(stub.calls.length, 1)
  assert.equal(stub.calls[0].init?.method, "GET")
  assert.equal(stub.parseCalls(), 0)
})

test("ordinary JSON 503 GET is a safe retryable unavailable failure", async () => {
  const stub = stubTransport(response(JSON.stringify({ error: serverText })))
  assert.deepEqual(await stub.transport.get("/api/test", stub.parse), {
    status: "failed",
    message: unavailable,
    retryable: true,
  })
  assert.equal(stub.parseCalls(), 0)
})

test("malformed JSON 503 GET remains a safe unavailable failure", async () => {
  const stub = stubTransport(response(`{"code":"STATIC_PREVIEW",${serverText}`))
  assert.deepEqual(await stub.transport.get("/api/test", stub.parse), {
    status: "failed",
    message: unavailable,
    retryable: true,
  })
  assert.equal(stub.calls.length, 1)
  assert.equal(stub.parseCalls(), 0)
})

test("non-JSON 503 GET does not interpret a static-preview marker", async () => {
  const stub = stubTransport(
    response(JSON.stringify({ code: "STATIC_PREVIEW" }), 503, "text/plain")
  )
  assert.deepEqual(await stub.transport.get("/api/test", stub.parse), {
    status: "failed",
    message: unavailable,
    retryable: true,
  })
})

test("static-preview POST 503 stays definitively rejected without replay", async () => {
  const stub = stubTransport(
    response(JSON.stringify({ code: "STATIC_PREVIEW", error: serverText }))
  )
  const body = { token: "fictional-token", selected: [0] }
  assert.deepEqual(await stub.transport.post("/api/test", stub.parse, body), {
    status: "rejected",
    message: unavailable,
    code: 503,
  })
  assert.equal(stub.calls.length, 1)
  assert.equal(stub.calls[0].init?.method, "POST")
  assert.equal(stub.calls[0].init?.body, JSON.stringify(body))
  assert.equal(stub.parseCalls(), 0)
})

test("non-JSON successful GET is safe invalid data, not a static-preview failure", async () => {
  const stub = stubTransport(response(serverText, 200, "text/html"))
  assert.deepEqual(await stub.transport.get("/api/test", stub.parse), {
    status: "failed",
    message: "The local service returned invalid data.",
    retryable: false,
  })
  assert.equal(stub.parseCalls(), 0)
})

test("non-JSON successful POST is uncertain and is not replayed", async () => {
  const stub = stubTransport(response(serverText, 200, "text/html"))
  assert.deepEqual(await stub.transport.post("/api/test", stub.parse, {}), {
    status: "uncertain",
    message: "The write outcome could not be verified.",
  })
  assert.equal(stub.calls.length, 1)
  assert.equal(stub.parseCalls(), 0)
})
