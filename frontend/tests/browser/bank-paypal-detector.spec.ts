import { expect, test } from "./fixtures"

for (const learn of [false, true]) {
  test(`literal bank PayPal candidate works offline and waits for explicit acceptance, learn=${learn}`, async ({ shell }) => {
    const description = "Card purchase PaYpAl * Fictional stationery"
    await shell.seedReviewTransactions([description])
    shell.setModelOffline(true)
    const before = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()
    await shell.page.goto(`${shell.productionUrl}/#review`)
    await shell.page.getByRole("button", { name: "Run local categorization", exact: true }).click()
    await expect(shell.page.getByRole("heading", { name: description, exact: true })).toBeVisible()
    await expect(shell.page.getByRole("combobox", { name: "Transaction type", exact: true })).toContainText("PayPal transfer")
    await expect(shell.page.getByText(/The retained bank description contains “paypal”/)).toBeVisible()
    await expect(shell.page.getByRole("combobox", { name: "Category", exact: true })).toHaveCount(0)
    const afterProposal = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()
    expect(afterProposal).toEqual(before)
    const groups = await (await shell.api.get(`${shell.productionUrl}/api/categorization/groups?source=ledger&status=pending`)).json()
    expect(groups.groups[0]).toMatchObject({ proposed_kind: "paypal_transfer", proposed_category: null, reason: "literal_bank_paypal" })
    const reuse = shell.page.getByRole("checkbox", { name: /^Reuse confirmed type and category for matching descriptions/ })
    await reuse.setChecked(learn)
    await shell.page.getByRole("button", { name: "Confirm this group", exact: true }).last().click()
    await expect(shell.page.getByText(/1 directly confirmed/)).toBeVisible()
    const after = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()
    expect(after[0]).toMatchObject({ transaction_type: "paypal_transfer", amount_cents: -425, category: "Other", classification_status: "accepted" })
    const rules = await (await shell.api.get(`${shell.productionUrl}/api/transaction-type-rules`)).json()
    expect(rules.rules).toHaveLength(learn ? 1 : 0)
    if (learn) expect(rules.rules[0].kind).toBe("paypal_transfer")
  })
}

test("nonliteral processor text remains model-dependent and is not silently classified as PayPal", async ({ shell }) => {
  await shell.seedReviewTransactions(["Fictional generic payment processor"])
  shell.setModelOffline(true)
  await shell.page.goto(`${shell.productionUrl}/#review`)
  await shell.page.getByRole("button", { name: "Run local categorization", exact: true }).click()
  await expect(shell.page.getByText(/Local model unavailable/).first()).toBeVisible()
  const rows = await (await shell.api.get(`${shell.productionUrl}/api/transactions`)).json()
  expect(rows[0].transaction_type).toBe("expense")
  expect(rows[0].classification_status).not.toBe("accepted")
})
