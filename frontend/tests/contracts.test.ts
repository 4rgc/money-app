import assert from "node:assert/strict"
import { test } from "node:test"
import {
  canonicalCategories,
  parseCategorizationInfo,
  parseGroupPage,
  validateApprovalRequest,
} from "../src/lib/api/categorization.ts"
import { createApiClient } from "../src/lib/api/client.ts"
import { ContractError } from "../src/lib/api/contract.ts"
import {
  parseReport,
  parseSummary,
  parseTransaction,
  parseUpdateResult,
  validateReviewFields,
} from "../src/lib/api/ledger.ts"
import { formatCadCents, parseCadCents } from "../src/lib/money/cad.ts"

const fingerprint = "a".repeat(64)

test("categorization writes validate revisions, categories, and sample-only limits", () => {
  const valid = validateApprovalRequest({
    source: "ledger",
    selections: [
      {
        group_id: "fictional-group",
        revision: 4,
        category: canonicalCategories[0],
      },
    ],
    exclude_groups: [{ group_id: "fictional-excluded", revision: 2 }],
  })
  assert.equal(valid.source, "ledger")
  assert.throws(() =>
    validateApprovalRequest({
      source: "samples",
      selections: [
        { group_id: "fictional-group", revision: 4, category: "Custom" },
      ],
    })
  )
  assert.throws(() =>
    validateApprovalRequest({
      source: "samples",
      remember_exact: true,
      selections: [{ group_id: "fictional-group", revision: 4 }],
    })
  )
  assert.throws(() =>
    validateApprovalRequest({
      source: "ledger",
      selections: [
        { group_id: "same-group", revision: 4 },
        { group_id: "same-group", revision: 4 },
      ],
    })
  )
})

test("overview summary requires PayPal completeness fields and preserves the backend incomplete flag", () => {
  const base = {
    categories: {}, total_cents: 0, unreviewed_count: 0, omitted_count: 0,
    category_review_count: 0, unknown_import_count: 0,
    paypal_unresolved_count: 2, paypal_overlap_count: 1, incomplete: true, mode: "actual",
  }
  assert.equal(parseSummary(base).incomplete, true)
  assert.throws(() => parseSummary({
    categories: {}, total_cents: 0, unreviewed_count: 0, omitted_count: 0,
    category_review_count: 0, unknown_import_count: 0, mode: "actual",
  }), ContractError)
  assert.throws(() => parseSummary({ ...base, paypal_overlap_count: -1 }), ContractError)
})

test("sample categorization calls require the current fingerprint without sending it", async () => {
  let lastInput: RequestInfo | URL | undefined
  let lastInit: RequestInit | undefined
  const client = createApiClient({
    fetcher: async (input, init) => {
      lastInput = input
      lastInit = init
      if (String(input).includes("/start")) {
        return jsonResponse({
          id: "fictional-job",
          status: "running",
          total: 0,
        })
      }
      return jsonResponse({
        groups: [],
        total: 0,
        counts: {
          rows: 0,
          eligible: 0,
          proposed: 0,
          exceptions: 0,
          accepted: 0,
        },
      })
    },
  })
  assert.throws(() => client.categorizationGroups("samples"))
  assert.equal(lastInput, undefined)
  const started = await client.startCategorization("samples", 1000, fingerprint)
  assert.equal(started.status, "ok")
  assert.equal(lastInput, "/api/categorization/start")
  assert.equal(String(lastInit?.body).includes(fingerprint), false)
  const groups = await client.categorizationGroups(
    "samples",
    "proposed",
    0,
    20,
    fingerprint
  )
  assert.equal(groups.status, "ok")
  assert.equal(String(lastInput).includes(fingerprint), false)
})

test("categorization info binds only the samples source to its exposed fingerprint", () => {
  const info = parseCategorizationInfo({
    categories: ["Dining"],
    sources: {
      ledger: { rows: 0, eligible: 0, proposed: 0, exceptions: 0, accepted: 0 },
      samples: {
        rows: 1,
        eligible: 1,
        proposed: 0,
        exceptions: 0,
        accepted: 0,
        source_hash: fingerprint,
      },
    },
    model: "fictional-local-model",
    active_job: null,
    versions: {},
  })
  assert.equal(info.sources.samples.source_hash, fingerprint)
  assert.equal("source_hash" in info.sources.ledger, false)
  assert.throws(
    () =>
      parseCategorizationInfo({
        categories: [],
        sources: {
          ledger: {
            rows: 0,
            eligible: 0,
            proposed: 0,
            exceptions: 0,
            accepted: 0,
          },
          samples: {
            rows: 0,
            eligible: 0,
            proposed: 0,
            exceptions: 0,
            accepted: 0,
          },
        },
        model: "fictional",
        active_job: null,
        versions: {},
      }),
    ContractError
  )
})

test("response contracts reject unsafe transaction IDs and fractional cents", () => {
  const transaction = {
    id: Number.MAX_SAFE_INTEGER + 1,
    import_id: 1,
    source_row: 2,
    account: "Fictional account",
    date: "2026-01-02",
    description: "Fictional purchase",
    amount_cents: -123,
    kind: "expense",
    category: "Merchant-defined freeform",
    irregular: false,
    group_name: "",
  }
  assert.throws(() => parseTransaction(transaction), ContractError)
  assert.throws(
    () => parseTransaction({ ...transaction, id: 1, amount_cents: -12.3 }),
    ContractError
  )
  assert.throws(
    () =>
      parseUpdateResult({
        updated: 1,
        review: {
          kind: "expense",
          category: "Dining",
          irregular: 1,
          group_name: "",
        },
      }),
    ContractError
  )
  assert.throws(
    () => parseGroupPage({ groups: [{ id: 42 }], total: 1, counts: {} }),
    ContractError
  )
})

test("manual transaction categories stay freeform while review fields are validated", () => {
  assert.equal(
    validateReviewFields({
      kind: "expense",
      category: "User's own category",
      irregular: false,
      group_name: "",
    }).category,
    "User's own category"
  )
  assert.throws(() =>
    validateReviewFields({
      kind: "expense",
      category: "",
      irregular: false,
      group_name: "",
    })
  )
})

test("report money values remain safe integer cents", () => {
  assert.throws(
    () =>
      parseReport({
        summary: {
          categories: { Dining: 1.01 },
          total_cents: 1,
          unreviewed_count: 0,
          omitted_count: 0,
          category_review_count: 0,
          unknown_import_count: 0,
          paypal_unresolved_count: 0,
          paypal_overlap_count: 0,
          incomplete: false,
          mode: "actual",
        },
        transactions: [],
      }),
    ContractError
  )
})

test("CAD helpers preserve cents exactly, including negative sub-dollar values", () => {
  assert.equal(parseCadCents("90071992547409.91"), Number.MAX_SAFE_INTEGER)
  assert.equal(parseCadCents("1.005"), null)
  assert.equal(parseCadCents("-0.01"), -1)
  assert.equal(formatCadCents(-1), "-$0.01")
  assert.equal(formatCadCents(12345), "$123.45")
  assert.throws(() => formatCadCents(Number.MAX_SAFE_INTEGER + 1))
})

function jsonResponse(value: unknown, status = 200): Response {
  const response = new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  })
  Object.defineProperty(response, "url", { value: "http://127.0.0.1/api/test" })
  return response
}

test("API adapter sends same-origin no-store JSON and maps known conflict safely", async () => {
  let requestInit: RequestInit | undefined
  const client = createApiClient({
    fetcher: async (_input, init) => {
      requestInit = init
      return jsonResponse(
        { error: "Fictional payload must not appear in messages." },
        409
      )
    },
  })
  const result = await client.updateTransaction(
    3,
    {
      kind: "expense",
      category: "Dining",
      irregular: false,
      group_name: "",
    },
    {
      kind: "expense",
      category: "Uncategorized",
      irregular: false,
      group_name: "",
    }
  )
  assert.equal(result.status, "conflict")
  if (result.status === "conflict") {
    assert.equal(result.message.includes("Fictional payload"), false)
  }
  assert.equal(requestInit?.cache, "no-store")
  assert.equal(requestInit?.credentials, "same-origin")
  assert.equal(requestInit?.redirect, "error")
  assert.equal(
    (requestInit?.headers as Record<string, string>)["Content-Type"],
    "application/json"
  )
})

test("API adapter separates definitive rejection from uncertain write outcomes", async () => {
  const rejectedClient = createApiClient({
    fetcher: async () => jsonResponse({ error: "ignored" }, 400),
  })
  const serverFailureClient = createApiClient({
    fetcher: async () => jsonResponse({ error: "ignored" }, 500),
  })
  const unavailableClient = createApiClient({
    fetcher: async () => jsonResponse({ error: "ignored" }, 503),
  })
  const rejected = await rejectedClient.commitImport("fictional-token", [0])
  const uncertain = await serverFailureClient.commitImport(
    "fictional-token",
    [0]
  )
  const unavailable = await unavailableClient.commitImport(
    "fictional-token",
    [0]
  )
  assert.equal(rejected.status, "rejected")
  assert.equal(uncertain.status, "uncertain")
  assert.equal(unavailable.status, "rejected")
})

test("malformed successful mutation is uncertain; malformed read is a safe failure", async () => {
  const client = createApiClient({
    fetcher: async () => jsonResponse({ success: true }),
  })
  const mutation = await client.commitImport("fictional-token", [0])
  const read = await client.categorizationInfo()
  assert.equal(mutation.status, "uncertain")
  assert.equal(read.status, "failed")
})

test("bounded timeout marks writes uncertain and read aborts distinct", async () => {
  const fetcher: typeof fetch = async (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => reject(new DOMException("aborted", "AbortError")),
        { once: true }
      )
    })
  const client = createApiClient({ fetcher, timeoutMs: 2 })
  assert.equal(
    (await client.commitImport("fictional-token", [0])).status,
    "uncertain"
  )
  assert.equal((await client.transactions()).status, "aborted")
})

test("requests reject duplicate/unsafe selected indexes before transport", async () => {
  let calls = 0
  const client = createApiClient({
    fetcher: async () => {
      calls += 1
      return jsonResponse({ imported: 1 })
    },
  })
  assert.throws(() => client.commitImport("fictional-token", [0, 0]))
  assert.throws(() =>
    client.commitImport("fictional-token", [Number.MAX_SAFE_INTEGER + 1])
  )
  assert.throws(() =>
    client.previewImport("fictional CSV", 1, {
      date: "Date",
      description: "Description",
      amount: "Amount",
      private_payload: "not accepted",
    })
  )
  assert.equal(calls, 0)
})

test("network loss after a write is uncertain and is never replayed", async () => {
  let calls = 0
  const client = createApiClient({
    fetcher: async () => {
      calls += 1
      throw new TypeError("fictional disconnect")
    },
  })
  const result = await client.commitImport("fictional-token", [0])
  assert.equal(result.status, "uncertain")
  assert.equal(calls, 1)
})

test("coverage timeline parses holes and close dates, and rejects reversed spans", async () => {
  const { parseCoverageTimeline } = await import("../src/lib/api/ledger.ts")
  const item = { account_id: 2, account: "Fictional card", closed_on: null, holes: [{ from: "2026-09-26", to: "2026-09-30" }],
    ranges: [{ import_id: 1, from: "2026-09-15", to: "2026-09-25", inferred: true }] }
  assert.deepEqual(parseCoverageTimeline([item]), [item])
  assert.equal(parseCoverageTimeline([{ ...item, closed_on: "2026-10-31" }])[0].closed_on, "2026-10-31")
  assert.throws(() => parseCoverageTimeline([{ ...item, holes: [{ from: "2026-09-30", to: "2026-09-26" }] }]))
  assert.throws(() => parseCoverageTimeline([{ ...item, closed_on: "soon" }]))
})

test("covered ranges parse, and impossible or reversed ranges are contract errors", async () => {
  const { parseImportRanges, parseImportPreview, validCoveredRange } = await import("../src/lib/api/ledger.ts")
  const range = { import_id: 1, account_id: 2, account: "Fictional card", covered_from: "2026-09-01", covered_to: "2026-09-30", inferred: true, revision: 1 }
  assert.deepEqual(parseImportRanges([range]), [range])
  assert.throws(() => parseImportRanges([{ ...range, covered_from: "2026-10-01" }]))
  assert.throws(() => parseImportRanges([{ ...range, covered_to: "2026-02-30" }]))
  const preview = { token: "t", already_imported: false, adapter: "generic", rows: [], covers: { from: "2026-09-01", to: "2026-09-30" } }
  assert.deepEqual(parseImportPreview(preview).adapter, "generic")
  assert.throws(() => parseImportPreview({ ...preview, covers: undefined }))
  assert.equal(validCoveredRange({ from: "2026-09-30", to: "2026-09-01" }), false)
})
