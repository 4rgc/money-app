import assert from "node:assert/strict"
import { test } from "node:test"
import { createApiClient } from "../src/lib/api/client.ts"
import { ContractError } from "../src/lib/api/contract.ts"
import { parseTransactionSource } from "../src/lib/api/ledger.ts"

function fixture() {
  return {
    transaction_id: 123,
    import_id: 4,
    account: "Fictional card",
    source_row: 2,
    headers: ["日付", "Description", "Amount", " Extra 欄 ", "Notes"],
    values: [
      "2026-01-02",
      "  Café 架空ストア 한글  ",
      "-12.30",
      "",
      "first line\n二行目\r\n<script>fictional text</script>\t ",
    ],
    mapping: {
      date: "日付",
      description: "Description",
      amount: "Amount",
      date_format: "%Y-%m-%d",
      expense_positive: false,
      institution: "fictional",
    },
  }
}

function response(value: unknown, status = 200) {
  const result = new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  })
  Object.defineProperty(result, "url", {
    value: "http://127.0.0.1/api/transactions/source?id=123",
  })
  return result
}

test("original row preserves mixed scripts, extra columns, blanks and multiline cells verbatim", () => {
  const original = fixture()
  assert.deepEqual(parseTransactionSource(original), original)
})

test("source mapping accepts absent institution and retains JSON-safe extra persisted keys", () => {
  const original = fixture()
  const mapping: Record<string, unknown> = { ...original.mapping }
  delete mapping.institution
  const extras = {
    configured: { columns: ["Extra 欄"], enabled: true, count: 2, absent: null },
  }
  const parsed = parseTransactionSource({
    ...original,
    mapping: { ...mapping, ...extras },
  })
  assert.deepEqual(parsed.mapping, { ...mapping, ...extras })
  assert.equal("institution" in parsed.mapping, false)
})

test("source mapping rejects missing or mistyped required fields and institution", () => {
  for (const key of ["date", "description", "amount", "date_format", "expense_positive"]) {
    const mapping: Record<string, unknown> = { ...fixture().mapping }
    delete mapping[key]
    assert.throws(() => parseTransactionSource({ ...fixture(), mapping }), ContractError)
    mapping[key] = key === "expense_positive" ? "false" : false
    assert.throws(() => parseTransactionSource({ ...fixture(), mapping }), ContractError)
  }
  for (const institution of [null, false, 42, []]) {
    assert.throws(() => parseTransactionSource({
      ...fixture(), mapping: { ...fixture().mapping, institution },
    }), ContractError)
  }
})

test("source mapping rejects non-JSON-safe extra values", () => {
  const circular: Record<string, unknown> = {}
  circular.self = circular
  for (const extra of [undefined, NaN, Infinity, () => "not JSON", 1n, circular]) {
    assert.throws(() => parseTransactionSource({
      ...fixture(), mapping: { ...fixture().mapping, extra },
    }), ContractError)
  }
})

test("transaction, import and source-row identifiers must be positive safe integers", () => {
  for (const key of ["transaction_id", "import_id", "source_row"]) {
    for (const id of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, "123", null]) {
      assert.throws(() => parseTransactionSource({ ...fixture(), [key]: id }), ContractError)
    }
  }
})

test("source contracts reject mismatched arrays, non-text cells and invalid containers", () => {
  for (const change of [
    { headers: ["only one"] },
    { values: [] },
    { headers: "not an array" },
    { values: null },
    { headers: [1, ...fixture().headers.slice(1)] },
    { values: [null, ...fixture().values.slice(1)] },
    { account: 42 },
    { mapping: [] },
  ]) {
    assert.throws(() => parseTransactionSource({ ...fixture(), ...change }), ContractError)
  }
  for (const value of [null, [], "source"]) {
    assert.throws(() => parseTransactionSource(value), ContractError)
  }
})

test("transactionSource is lazy and fetches only the requested original row by GET", async () => {
  const calls: { input: RequestInfo | URL; init?: RequestInit }[] = []
  const api = createApiClient({
    fetcher: async (input, init) => {
      calls.push({ input, init })
      return response(fixture())
    },
  })
  assert.equal(calls.length, 0)
  assert.deepEqual(await api.transactionSource(123), { status: "ok", value: fixture() })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].input, "/api/transactions/source?id=123")
  assert.equal(calls[0].init?.method, "GET")
  assert.equal(calls[0].init?.cache, "no-store")
  assert.equal(calls[0].init?.body, undefined)
})

test("transactionSource rejects unsafe request IDs before any network access", () => {
  let calls = 0
  const api = createApiClient({
    fetcher: async () => { calls += 1; return response(fixture()) },
  })
  for (const id of [0, -1, 1.1, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity]) {
    assert.throws(() => api.transactionSource(id), ContractError)
  }
  assert.equal(calls, 0)
})

test("transactionSource safely rejects mismatched identity and malformed successful payloads", async () => {
  for (const value of [
    { ...fixture(), transaction_id: 124 },
    { ...fixture(), values: [] },
    { ...fixture(), mapping: {} },
  ]) {
    const api = createApiClient({ fetcher: async () => response(value) })
    assert.deepEqual(await api.transactionSource(123), {
      status: "failed",
      message: "The local service returned invalid data.",
      retryable: false,
    })
  }
})

test("transactionSource never returns another transaction's valid original row", async () => {
  const other = { ...fixture(), transaction_id: 124 }
  assert.equal(parseTransactionSource(other).transaction_id, 124)
  let calls = 0
  const api = createApiClient({
    fetcher: async () => { calls += 1; return response(other) },
  })
  assert.deepEqual(await api.transactionSource(123), {
    status: "failed",
    message: "The local service returned invalid data.",
    retryable: false,
  })
  assert.equal(calls, 1)
})

test("original-row failures stay safe and never fall back to another request", async () => {
  let calls = 0
  const api = createApiClient({
    fetcher: async () => {
      calls += 1
      return response({ error: "Fictional source text must not leak." }, 404)
    },
  })
  assert.deepEqual(await api.transactionSource(123), {
    status: "failed",
    message: "The local service could not complete the request.",
    retryable: false,
  })
  assert.equal(calls, 1)
})
