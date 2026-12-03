import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { test } from "node:test"

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/"))
      return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context)
    return nextResolve(specifier, context)
  },
})
const { createApiClient } = await import("../src/lib/api/client.ts")
const { TypeRulesStore } = await import("../src/features/rules/type-rules-store.ts")
function response(path: string, value: unknown) {
  const result = Response.json(value)
  Object.defineProperty(result, "url", { value: `http://127.0.0.1${path}` })
  return result
}

function rule(overrides: Record<string, unknown> = {}) {
  return {
    id: 1, description: "Fictional transfer description", account_scope: "Fictional chequing",
    institution_scope: "Fictional bank", source_type_scope: "", country_scope: "", direction_scope: "",
    kind: "transfer", active: 1, revision: 4,
    match_scope: "exact", ...overrides,
  }
}

test("ledger type-rule client validates list and revision-bound preview/update contracts", async () => {
  const requests: { path: string; body?: Record<string, unknown> }[] = []
  const client = createApiClient({ fetcher: async (input, init) => {
    const path = String(input)
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined
    requests.push({ path, body })
    if (path === "/api/transaction-type-rules")
      return response(path, { rules: [rule()] })
    if (path === "/api/transaction-type-rules/preview")
      return response(path, { rule_id: 1, revision: 4, action: "update_type", kind: "expense",
        preview_token: "fictional-preview", impacts: { pending: 2, derived: 1, protected: 3 } })
    return response(path, { rule_id: 1, revision: 5, action: "update_type", kind: "expense", active: 1 })
  } })
  const rules = await client.transactionTypeRules()
  assert.equal(rules.status, "ok", JSON.stringify(rules))
  if (rules.status === "ok") assert.deepEqual(rules.value, [rule()])
  const preview = await client.previewTransactionTypeRule({ rule_id: 1, revision: 4, action: "update_type", kind: "expense" })
  assert.equal(preview.status, "ok")
  if (preview.status === "ok") {
    assert.equal("preview_token" in preview.value, true)
    if ("preview_token" in preview.value) assert.deepEqual(preview.value.impacts, { pending: 2, derived: 1, protected: 3 })
  }
  const updated = await client.updateTransactionTypeRule({ rule_id: 1, revision: 4, action: "update_type", kind: "expense", preview_token: "fictional-preview" })
  assert.equal(updated.status, "ok")
  if (updated.status === "ok") assert.equal("active" in updated.value && updated.value.revision, 5)
  assert.deepEqual(requests.map(item => item.path), [
    "/api/transaction-type-rules", "/api/transaction-type-rules/preview", "/api/transaction-type-rules/update",
  ])
  assert.equal(requests[1].body?.kind, "expense")
  assert.equal(requests[2].body?.preview_token, "fictional-preview")
})

test("type-rule contracts reject malformed rules and stale or unsupported mutations", async () => {
  const badList = createApiClient({ fetcher: async input => response(String(input), { rules: [rule({ match_scope: "prefix" })] }) })
  assert.notEqual((await badList.transactionTypeRules()).status, "ok")
  const client = createApiClient({ fetcher: async input => response(String(input), {
    rule_id: 1, revision: 4, action: "update_type", kind: "expense",
    preview_token: "fictional-preview", impacts: { pending: 0, derived: 0, protected: 0 },
  }) })
  assert.throws(() => client.previewTransactionTypeRule({ rule_id: 1, revision: 4, action: "update_type", kind: "not-a-type" }))
  const stale = createApiClient({ fetcher: async input => response(String(input), {
    rule_id: 1, revision: 4, action: "update_type", kind: "expense", active: 1,
  }) })
  assert.notEqual((await stale.updateTransactionTypeRule({
    rule_id: 1, revision: 4, action: "update_type", kind: "expense", preview_token: "fictional-preview",
  })).status, "ok")
})

test("saved type-rule reads preserve PayPal transfer identity", async () => {
  const requests: string[] = []
  const client = createApiClient({ fetcher: async input => {
    const path = String(input)
    requests.push(path)
    return response(path, { rules: [rule({ kind: "paypal_transfer" })] })
  } })
  const result = await client.transactionTypeRules()
  assert.equal(result.status, "ok")
  if (result.status === "ok") assert.equal(result.value[0]?.kind, "paypal_transfer")
  assert.deepEqual(requests, ["/api/transaction-type-rules"])
})

test("PayPal transfer type-rule preview and update round-trip the movement kind", async () => {
  const requests: { path: string; body?: Record<string, unknown> }[] = []
  const client = createApiClient({ fetcher: async (input, init) => {
    const path = String(input)
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined
    requests.push({ path, body })
    if (path.endsWith("/preview")) return response(path, {
      rule_id: 1, revision: 4, action: "update_type", kind: "paypal_transfer",
      preview_token: "fictional-paypal-preview",
      impacts: { pending: 3, derived: 2, protected: 1 },
    })
    return response(path, {
      rule_id: 1, revision: 5, action: "update_type", kind: "paypal_transfer", active: 1,
    })
  } })
  const preview = await client.previewTransactionTypeRule({
    rule_id: 1, revision: 4, action: "update_type", kind: "paypal_transfer",
  })
  assert.equal(preview.status, "ok")
  if (preview.status === "ok") assert.equal(preview.value.kind, "paypal_transfer")
  const updated = await client.updateTransactionTypeRule({
    rule_id: 1, revision: 4, action: "update_type", kind: "paypal_transfer",
    preview_token: "fictional-paypal-preview",
  })
  assert.equal(updated.status, "ok")
  if (updated.status === "ok") assert.equal(updated.value.kind, "paypal_transfer")
  assert.deepEqual(requests.map(request => request.body?.kind), ["paypal_transfer", "paypal_transfer"])
})

test("type-rule updates require exactly the next revision", async () => {
  const client = createApiClient({ fetcher: async input => response(String(input), {
    rule_id: 1, revision: 6, action: "update_type", kind: "expense", active: 1,
  }) })
  assert.notEqual((await client.updateTransactionTypeRule({
    rule_id: 1, revision: 4, action: "update_type", kind: "expense", preview_token: "fictional-preview",
  })).status, "ok")
})

test("uncertain type-rule update reconciles a newer matching rule without replay", async () => {
  const initial = rule()
  const saved = rule({ kind: "expense", revision: 5 })
  let reads = 0, writes = 0
  const api = {
    transactionTypeRules: async () => ({ status: "ok", value: [reads++ === 0 ? initial : saved] }),
    previewTransactionTypeRule: async () => ({ status: "ok", value: {
      rule_id: 1, revision: 4, action: "update_type", kind: "expense",
      preview_token: "fictional-preview", impacts: { pending: 2, derived: 1, protected: 3 },
    } }),
    updateTransactionTypeRule: async () => { writes++; return { status: "uncertain", message: "Fictional lost reply" } },
  }
  const store = new TypeRulesStore(api as never)
  await store.load()
  store.edit({ action: "update_type", kind: "expense" })
  await store.preview()
  await store.apply()
  assert.equal(store.getSnapshot().write?.status, "uncertain")
  await store.recover()
  assert.equal(store.getSnapshot().write, null)
  assert.equal(store.getSnapshot().rules[0]?.kind, "expense")
  assert.equal(writes, 1)
})

test("uncertain type-rule update stays locked for a higher revision or changed active/scope state", async () => {
  for (const saved of [
    rule({ kind: "expense", revision: 6 }),
    rule({ kind: "expense", revision: 5, active: 0 }),
    rule({ kind: "expense", revision: 5, direction_scope: "outflow" }),
  ]) {
    let reads = 0, writes = 0
    const api = {
      transactionTypeRules: async () => ({ status: "ok", value: [reads++ === 0 ? rule() : saved] }),
      previewTransactionTypeRule: async () => ({ status: "ok", value: {
        rule_id: 1, revision: 4, action: "update_type", kind: "expense",
        preview_token: "fictional-preview", impacts: { pending: 0, derived: 0, protected: 0 },
      } }),
      updateTransactionTypeRule: async () => { writes++; return { status: "uncertain", message: "Fictional lost reply" } },
    }
    const store = new TypeRulesStore(api as never)
    await store.load()
    store.edit({ action: "update_type", kind: "expense" })
    await store.preview()
    await store.apply()
    await store.recover()
    assert.equal(store.getSnapshot().write?.status, "uncertain")
    assert.equal(writes, 1)
    api.transactionTypeRules = async () => ({ status: "ok", value: [rule({ kind: "expense", revision: 5 })] })
    await store.recover()
    assert.equal(store.getSnapshot().write, null)
  }
})
