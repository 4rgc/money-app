import assert from "node:assert/strict"
import test from "node:test"
import { validatedApiOrigin } from "../dev-proxy.ts"

test("development API target accepts only explicit literal loopback origins", () => {
  assert.equal(validatedApiOrigin(undefined), undefined)
  assert.equal(validatedApiOrigin("http://127.0.0.1:8765"), "http://127.0.0.1:8765")
  for (const invalid of [
    "http://localhost:8765",
    "https://127.0.0.1:8765",
    "http://0.0.0.0:8765",
    "http://192.168.1.2:8765",
    "http://user@127.0.0.1:8765",
    "http://127.0.0.1:8765/api",
    "http://127.0.0.1:8765?x=1",
    "http://127.0.0.1:8765#fragment",
  ]) {
    assert.equal(validatedApiOrigin(invalid), undefined, invalid)
  }
})
