import { test } from "node:test"
import assert from "node:assert/strict"
import { safeImportError } from "../src/lib/api/import-errors.ts"
import { createApiTransport } from "../src/lib/api/transport.ts"

test("import errors expose only exact application-owned messages and anchored row patterns", () => {
  for (const suffix of ["malformed CSV/TSV field.", "wrong number of fields.", "invalid date or amount.", "description is empty or too long."])
    assert.equal(safeImportError(`Row 12: ${suffix}`), `Row 12: ${suffix}`)
  for (const message of ["No transaction rows found.", "Preview expired. Preview the file again.", "This account changed since preview. Preview the file again to review duplicates."])
    assert.equal(safeImportError(message), message)
  for (const message of [null, {}, "<script>private</script>", "Row 1: private merchant", "Row 0: invalid date or amount.", "Row 1: invalid date or amount.\n", "Row 1: invalid date or amount.\nprivate", "No transaction rows found. private", "Row 9999999999999999: wrong number of fields."])
    assert.equal(safeImportError(message), null)
  assert.equal(safeImportError("Column names must match the file. Available: PRIVATE, <script>\nsecret"),
    "Column names must match the file. Enter the exact date, description and amount header names.")
})

function response(error: unknown, url = "http://127.0.0.1/api/preview", status = 400) {
  const value = new Response(JSON.stringify({ error }), { status, headers: { "Content-Type": "application/json" } })
  Object.defineProperty(value, "url", { value: url })
  return value
}
test("transport scopes safe import messages to same-origin import JSON 400s", async () => {
  for (const [path, url, expected] of [
    ["/api/preview", "http://127.0.0.1/api/preview", "Row 2: invalid date or amount."],
    ["/api/commit", "http://127.0.0.1/api/commit", "Row 2: invalid date or amount."],
    ["/api/update", "http://127.0.0.1/api/update", "Check the entered values and try again."],
    ["/api/preview", "https://example.com/api/preview", "Check the entered values and try again."],
  ]) {
    const transport = createApiTransport({ fetcher: (async () => response("Row 2: invalid date or amount.", url)) as typeof fetch, timeoutMs: 1000 })
    assert.deepEqual(await transport.post(path, value => value, {}), { status: "rejected", message: expected, code: 400 })
  }
})
test("commit network, 500 and malformed success outcomes remain uncertain", async () => {
  for (const fetcher of [
    async () => { throw new Error("private payload") },
    async () => response("No transaction rows found.", "http://127.0.0.1/api/commit", 500),
    async () => response("private", "http://127.0.0.1/api/commit", 200),
  ]) {
    const transport = createApiTransport({ fetcher: fetcher as typeof fetch, timeoutMs: 1000 })
    const result = await transport.post("/api/commit", () => { throw new Error() }, {})
    assert.equal(result.status, "uncertain")
    assert.ok(!JSON.stringify(result).includes("private"))
  }
})
