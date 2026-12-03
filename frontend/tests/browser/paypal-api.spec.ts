import { createHash, randomBytes } from "node:crypto"
import { expect, test } from "./fixtures"
import { seedAccount, type Account } from "./account-helpers"
import { paypalCsv, paypalHeaders, type PayPalCsvRow } from "./paypal-fixtures"

type Shell = {
  api: import("@playwright/test").APIRequestContext
  productionUrl: string
  restartBackend(): Promise<void>
}

type PayPalAccount = { id: number; name: string; account_type: "paypal" }
type SourceRow = { source_row: number; headers: string[]; values: string[] }
type PayPalGroup = {
  id: string
  date: string
  time: string
  timezone: string
  status: "resolved" | "unresolved"
  kind: "purchase" | "refund" | "funding" | "bookkeeping" | "unresolved"
  amount_cents: number | null
  description: string
  source_rows: number[]
  reason: string | null
  rows: SourceRow[]
}
type FundingEvidence = {
  event_key: string
  date: string
  amount_cents: number
  settlement_eligible: boolean
  status: "matched" | "pending" | "unresolved"
  matched_transaction_id: number | null
  matched_account: string | null
  matched_date: string | null
  matched_amount_cents: number | null
  day_distance: number | null
}
type PersistedPayPalGroup = PayPalGroup & {
  funding_status: "none" | "matched" | "pending" | "unresolved"
  matched_transaction_ids: number[]
  funding: FundingEvidence[]
}
type Preview = {
  token: string
  already_imported: boolean
  adapter: "paypal"
  adapter_version: "paypal-csv-v1"
  groups: PayPalGroup[]
  counts: {
    source_rows: number
    groups: number
    purchases: number
    refunds: number
    funding: number
    bookkeeping: number
    unresolved: number
  }
}
type LedgerRow = {
  id: number
  import_id: number
  source_row: number
  account: string
  date: string
  description: string
  amount_cents: number
  kind: string
  category: string
  irregular: boolean | number
  group_name: string
  transaction_type: string
  paypal_transfer_status?: "pending" | "matched" | null
  review_version: number
}
type ReviewFields = { kind: string; category: string; irregular: boolean; group_name: string }

async function post<T>(shell: Shell, path: string, data: unknown): Promise<T> {
  const response = await shell.api.post(`${shell.productionUrl}${path}`, {
    headers: { Origin: shell.productionUrl },
    data,
  })
  expect(response.ok(), await response.text()).toBe(true)
  return response.json() as Promise<T>
}

async function get<T>(shell: Shell, path: string): Promise<T> {
  const response = await shell.api.get(`${shell.productionUrl}${path}`)
  expect(response.ok(), await response.text()).toBe(true)
  return response.json() as Promise<T>
}

async function createPayPalAccount(shell: Shell, name: string): Promise<PayPalAccount> {
  const result = await post<{ account: PayPalAccount }>(shell, "/api/accounts", {
    name,
    operation_id: randomBytes(16).toString("hex"),
    account_type: "paypal",
  })
  expect(result.account).toMatchObject({ name, account_type: "paypal" })
  return result.account
}

async function previewPayPal(shell: Shell, account: PayPalAccount, rows: readonly PayPalCsvRow[]) {
  const source = paypalCsv(rows)
  const preview = await post<Preview>(shell, "/api/preview", {
    source,
    account_id: account.id,
    mapping: { adapter: "paypal", date_format: "%m/%d/%Y" },
  })
  expect(preview.adapter).toBe("paypal")
  expect(preview.adapter_version).toBe("paypal-csv-v1")
  return { source, preview }
}

async function commitPayPal(shell: Shell, preview: Preview) {
  return post<{ imported: number }>(shell, "/api/commit", {
    token: preview.token,
    selected: preview.groups.map((_, index) => index),
  })
}

function digest(accountName: string, source: string) {
  return createHash("sha256").update(`${accountName}\0${source.replace(/^\uFEFF/, "")}`).digest("hex")
}

async function importBankRows(
  shell: Shell,
  account: Account,
  rows: readonly { date: string; description: string; amount: string }[],
) {
  const source = [
    "Date,Description,Amount",
    ...rows.map((row) => `${row.date},${row.description},${row.amount}`),
  ].join("\n")
  const preview = await post<{ token: string; rows: unknown[] }>(shell, "/api/preview", {
    source,
    account: account.name,
    mapping: {
      date: "Date",
      description: "Description",
      amount: "Amount",
      date_format: "%Y-%m-%d",
      expense_positive: false,
    },
  })
  await post(shell, "/api/commit", {
    token: preview.token,
    selected: preview.rows.map((_, index) => index),
  })
}

async function ledgerRows(shell: Shell) {
  return get<LedgerRow[]>(shell, "/api/transactions")
}

async function classifyPayPalTransfer(shell: Shell, row: LedgerRow) {
  const expected: ReviewFields = {
    kind: row.kind,
    category: row.category,
    irregular: Boolean(row.irregular),
    group_name: row.group_name,
  }
  return post(shell, "/api/update", {
    id: row.id,
    expected,
    expected_review_version: row.review_version,
    changes: { ...expected, kind: "paypal_transfer" },
  })
}

async function assignReportCategory(shell: Shell, row: LedgerRow) {
  const expected: ReviewFields = {
    kind: row.kind,
    category: row.category,
    irregular: Boolean(row.irregular),
    group_name: row.group_name,
  }
  return post(shell, "/api/update", {
    id: row.id,
    expected,
    expected_review_version: row.review_version,
    changes: { ...expected, category: "Other" },
  })
}

async function summaryCents(shell: Shell, month: string) {
  const summary = await get<{ total_cents: number }>(
    shell,
    `/api/summary?month=${month}&all=1`,
  )
  return summary.total_cents
}

async function paypalGroup(shell: Shell, id: string) {
  return get<PersistedPayPalGroup>(shell, `/api/paypal/groups?id=${encodeURIComponent(id)}`)
}

test("PayPal preview groups a completed CAD purchase with pending funding and retains every source row across restart", async ({ shell }) => {
  const account = await createPayPalAccount(shell, "Fictional PayPal purchase workspace")
  const { source, preview } = await previewPayPal(shell, account, [
    {
      Date: "03/10/2026", Time: "09:15:00", TimeZone: "PDT", Name: "Fictional Cedar Books",
      Type: "PreApproved Payment Bill User Payment", Status: "Completed", Currency: "CAD",
      Amount: "-18.40", Fees: "0.00", Total: "-18.40",
      Balance: "81.60", "Transaction ID": "FICTIONAL-PURCHASE-1001", "Item Title": "Fictional notebook",
    },
    {
      Date: "03/10/2026", Time: "09:15:00", TimeZone: "PDT", Name: "Fictional Cedar Books",
      Type: "Bank Deposit to PP Account ", Status: "Pending", Currency: "CAD", Amount: "18.40",
      Fees: "0.00", Total: "18.40",
      Balance: "100.00", "Transaction ID": "FICTIONAL-FUNDING-1001", "Item Title": "Fictional notebook",
    },
  ])

  expect(preview.already_imported).toBe(false)
  expect(preview.counts).toMatchObject({ source_rows: 2, purchases: 1, unresolved: 0 })
  expect(preview.groups).toHaveLength(1)
  expect(preview.groups[0]).toMatchObject({
    date: "2026-03-10",
    status: "resolved",
    kind: "purchase",
    amount_cents: -1840,
    description: "Fictional Cedar Books",
    source_rows: [2, 3],
    reason: null,
  })
  expect(preview.groups[0].rows).toHaveLength(2)
  expect(preview.groups[0].rows.map((row) => row.values)).toEqual([
    [
      "03/10/2026", "09:15:00", "PDT", "Fictional Cedar Books",
      "PreApproved Payment Bill User Payment", "Completed", "CAD", "-18.40", "0.00", "-18.40", "",
      "", "81.60", "FICTIONAL-PURCHASE-1001", "Fictional notebook",
    ],
    [
      "03/10/2026", "09:15:00", "PDT", "Fictional Cedar Books",
      "Bank Deposit to PP Account ", "Pending", "CAD", "18.40", "0.00", "18.40", "",
      "", "100.00", "FICTIONAL-FUNDING-1001", "Fictional notebook",
    ],
  ])
  expect(preview.groups[0].rows.map((row) => row.headers)).toEqual([paypalHeaders, paypalHeaders])

  await commitPayPal(shell, preview)
  const statusPath = `/api/imports/status?account_id=${account.id}&digest=${digest(account.name, source)}`
  await expect.poll(async () => (await get<{ finalized: boolean }>(shell, statusPath)).finalized).toBe(true)
  const committedStatus = await get<{ finalized: boolean; adapter: string; group_ids: string[]; import_id: number | null }>(shell, statusPath)
  expect(committedStatus).toMatchObject({ finalized: true, adapter: "paypal", group_ids: [preview.groups[0].id] })
  expect(committedStatus.import_id).toEqual(expect.any(Number))

  await shell.restartBackend()
  const reopenedStatus = await get<{ finalized: boolean; adapter: string; group_ids: string[] }>(shell, statusPath)
  expect(reopenedStatus).toMatchObject({
    finalized: true,
    adapter: "paypal",
    group_ids: [preview.groups[0].id],
  })
  const reopenedGroup = await get<PayPalGroup>(shell, `/api/paypal/groups?id=${encodeURIComponent(preview.groups[0].id)}`)
  expect(reopenedGroup).toMatchObject({
    id: preview.groups[0].id,
    status: "resolved",
    kind: "purchase",
    source_rows: [2, 3],
  })
  expect(reopenedGroup.rows).toHaveLength(2)
  expect(reopenedGroup.rows.map((row) => row.values)).toEqual(preview.groups[0].rows.map((row) => row.values))
})

test("foreign purchase and conversion evidence resolve to an exact CAD cost while funding remains non-spending", async ({ shell }) => {
  const account = await createPayPalAccount(shell, "Fictional PayPal foreign workspace")
  const { preview } = await previewPayPal(shell, account, [
    {
      Date: "04/12/2026", Time: "14:20:00", TimeZone: "UTC", Name: "Fictional Harbor Supply",
      Type: "PreApproved Payment Bill User Payment", Status: "Completed", Currency: "USD",
      Amount: "-12.00", Fees: "0.00", Total: "-12.00",
      Balance: "88.00", "Transaction ID": "FICTIONAL-PURCHASE-2001", "Item Title": "Fictional tool",
    },
    {
      Date: "04/12/2026", Time: "14:20:00", TimeZone: "UTC", Name: "Currency Conversion",
      Type: "General Currency Conversion", Status: "Completed", Currency: "CAD",
      Amount: "-16.20", Fees: "0.00", Total: "-16.20",
      Balance: "71.80", "Transaction ID": "FICTIONAL-CAD-CONVERSION-2001",
    },
    {
      Date: "04/12/2026", Time: "14:20:00", TimeZone: "UTC", Name: "Currency Conversion",
      Type: "General Currency Conversion", Status: "Completed", Currency: "USD",
      Amount: "12.00", Fees: "0.00", Total: "12.00",
      Balance: "100.00", "Transaction ID": "FICTIONAL-USD-CONVERSION-2001",
    },
    {
      Date: "04/12/2026", Time: "14:20:00", TimeZone: "UTC", Name: "Fictional Harbor Supply",
      Type: "Bank Deposit to PP Account ", Status: "Pending", Currency: "CAD",
      Amount: "16.20", Fees: "0.00", Total: "16.20",
      Balance: "100.00", "Transaction ID": "FICTIONAL-FUNDING-2001",
    },
  ])

  expect(preview.counts).toMatchObject({
    source_rows: 4,
    groups: 1,
    purchases: 1,
    funding: 1,
    unresolved: 0,
  })
  expect(preview.groups).toHaveLength(1)
  expect(preview.groups[0]).toMatchObject({
    status: "resolved",
    kind: "purchase",
    amount_cents: -1620,
    description: "Fictional Harbor Supply",
    source_rows: [2, 3, 4, 5],
    reason: null,
  })
  await commitPayPal(shell, preview)

  const transactions = await get<Array<{
    account: string
    date: string
    description: string
    amount_cents: number
    transaction_type?: string
  }>>(shell, "/api/transactions")
  const paypalTransactions = transactions.filter((row) => row.account === account.name)
  expect(paypalTransactions).toHaveLength(1)
  expect(paypalTransactions[0]).toMatchObject({
    date: "2026-04-12",
    description: "Fictional Harbor Supply",
    amount_cents: -1620,
  })
  const allSummary = await get<{ total_cents: number }>(shell, "/api/summary?month=&all=1")
  expect(allSummary.total_cents).toBe(1620)
})

test("unsupported PayPal evidence remains an inspectable unresolved problem through restart and read-only inspection", async ({ shell }) => {
  const account = await createPayPalAccount(shell, "Fictional PayPal unresolved workspace")
  const { preview } = await previewPayPal(shell, account, [{
    Date: "05/06/2026", Time: "08:00:00", TimeZone: "UTC", Name: "Fictional Unrecognized Event",
    Type: "Fictional Unsupported Event", Status: "Completed", Currency: "CAD",
    Amount: "-7.25", Fees: "0.00", Total: "-7.25",
    Balance: "92.75", "Transaction ID": "FICTIONAL-UNSUPPORTED-3001",
  }])

  expect(preview.counts).toMatchObject({ source_rows: 1, unresolved: 1, purchases: 0 })
  expect(preview.groups).toHaveLength(1)
  expect(preview.groups[0]).toMatchObject({
    status: "unresolved",
    kind: "unresolved",
    amount_cents: null,
    source_rows: [2],
  })
  expect(preview.groups[0].reason).toEqual(expect.any(String))
  await commitPayPal(shell, preview)

  const readProblems = async () => get<{ problems: Array<{
    id: string
    revision: number
    reason: string
    summary: string
    account: string
    date: string
    source_rows: number[]
  }> }>(shell, "/api/paypal/problems")
  let problems = await readProblems()
  expect(problems.problems).toHaveLength(1)
  const problem = problems.problems[0]
  expect(problem).toMatchObject({
    id: preview.groups[0].id,
    account: account.name,
    date: "2026-05-06",
    source_rows: [2],
  })
  expect(problem.reason).toEqual(expect.any(String))
  expect(problem.summary).toEqual(expect.any(String))

  await shell.restartBackend()
  problems = await readProblems()
  expect(problems.problems).toEqual([problem])
  const inspected = await get<PayPalGroup>(shell, `/api/paypal/groups?id=${encodeURIComponent(problem.id)}`)
  expect(inspected).toMatchObject({
    id: problem.id,
    revision: problem.revision,
    status: "unresolved",
    kind: "unresolved",
    reason: problem.reason,
    source_rows: [2],
  })
  expect(inspected.rows).toHaveLength(1)
  expect(inspected.rows[0]).toMatchObject({ source_row: 2 })
  expect((await readProblems()).problems).toEqual([problem])
})

test("funding matches the uniquely closest eligible bank movement and leaves the farther movement provisional", async ({ shell }) => {
  const paypal = await createPayPalAccount(shell, "Fictional PayPal nearest-match workspace")
  const bank = await seedAccount(shell.api, shell.productionUrl, "Fictional nearest-match bank")
  const { preview } = await previewPayPal(shell, paypal, [
    {
      Date: "01/31/2026", Time: "10:00:00", TimeZone: "UTC", Name: "Fictional North Market",
      Type: "PreApproved Payment Bill User Payment", Status: "Completed", Currency: "CAD",
      Amount: "-20.00", Fees: "0.00", Total: "-20.00",
      Balance: "80.00", "Transaction ID": "FICTIONAL-PURCHASE-4001",
    },
    {
      Date: "01/31/2026", Time: "10:00:00", TimeZone: "UTC", Name: "Fictional North Market",
      Type: "General Card Deposit", Status: "Completed", Currency: "CAD",
      Amount: "20.00", Fees: "0.00", Total: "20.00",
      Balance: "100.00", "Transaction ID": "FICTIONAL-FUNDING-4001",
    },
  ])
  await commitPayPal(shell, preview)

  await importBankRows(shell, bank, [
    { date: "2026-01-26", description: "Fictional PayPal funding five days earlier", amount: "-20.00" },
    { date: "2026-02-01", description: "Fictional PayPal funding one day later", amount: "-20.00" },
  ])
  let rows = await ledgerRows(shell)
  const merchant = rows.find((row) => row.account === paypal.name && row.description === "Fictional North Market")
  const candidates = rows.filter((row) => row.account === bank.name)
  expect(merchant).toBeDefined()
  expect(candidates).toHaveLength(2)
  await assignReportCategory(shell, merchant!)
  for (const candidate of candidates) await classifyPayPalTransfer(shell, candidate)

  rows = await ledgerRows(shell)
  expect(rows.find((row) => row.account === bank.name && row.date === "2026-01-26"))
    .toMatchObject({ transaction_type: "paypal_transfer", paypal_transfer_status: "pending", amount_cents: -2000 })
  expect(rows.find((row) => row.account === bank.name && row.date === "2026-02-01"))
    .toMatchObject({ transaction_type: "paypal_transfer", paypal_transfer_status: "matched", amount_cents: -2000 })
  const close = rows.find((row) => row.account === bank.name && row.date === "2026-02-01")
  expect(close).toBeDefined()
  const group = await paypalGroup(shell, preview.groups[0].id)
  expect(group).toMatchObject({
    funding_status: "matched",
    matched_transaction_ids: [close!.id],
    funding: [{
      status: "matched",
      matched_transaction_id: close!.id,
      matched_account: bank.name,
      matched_date: "2026-02-01",
      matched_amount_cents: -2000,
      day_distance: 1,
    }],
  })
  expect(await summaryCents(shell, "2026-01")).toBe(4000)
  expect(await summaryCents(shell, "2026-02")).toBe(0)
  expect((await get<{ problems: unknown[] }>(shell, "/api/paypal/problems")).problems).toEqual([])
})

test("funding window includes the seventh calendar day and leaves an eighth-day movement provisional", async ({ shell }) => {
  const paypal = await createPayPalAccount(shell, "Fictional PayPal window workspace")
  const bank = await seedAccount(shell.api, shell.productionUrl, "Fictional seven-day window bank")
  const { preview } = await previewPayPal(shell, paypal, [
    {
      Date: "01/10/2026", Time: "09:00:00", TimeZone: "UTC", Name: "Fictional Lantern Market",
      Type: "PreApproved Payment Bill User Payment", Status: "Completed", Currency: "CAD",
      Amount: "-3.00", Fees: "0.00", Total: "-3.00",
      Balance: "97.00", "Transaction ID": "FICTIONAL-PURCHASE-7101",
    },
    {
      Date: "01/10/2026", Time: "09:00:00", TimeZone: "UTC", Name: "Fictional Lantern Market",
      Type: "General Card Deposit", Status: "Completed", Currency: "CAD",
      Amount: "3.00", Fees: "0.00", Total: "3.00",
      Balance: "100.00", "Transaction ID": "FICTIONAL-FUNDING-7101",
    },
  ])
  await commitPayPal(shell, preview)
  await importBankRows(shell, bank, [
    { date: "2026-01-17", description: "Fictional seventh-day PayPal funding", amount: "-3.00" },
    { date: "2026-01-18", description: "Fictional eighth-day PayPal funding", amount: "-3.00" },
  ])
  const rows = await ledgerRows(shell)
  const purchase = rows.find((row) => row.account === paypal.name)
  const bankRows = rows.filter((row) => row.account === bank.name)
  expect(purchase).toBeDefined()
  expect(bankRows).toHaveLength(2)
  await assignReportCategory(shell, purchase!)
  for (const candidate of bankRows) await classifyPayPalTransfer(shell, candidate)
  const classified = await ledgerRows(shell)
  expect(classified.find((row) => row.account === bank.name && row.date === "2026-01-17"))
    .toMatchObject({ transaction_type: "paypal_transfer", paypal_transfer_status: "matched" })
  expect(classified.find((row) => row.account === bank.name && row.date === "2026-01-18"))
    .toMatchObject({ transaction_type: "paypal_transfer", paypal_transfer_status: "pending" })
  const group = await paypalGroup(shell, preview.groups[0].id)
  expect(group).toMatchObject({
    funding_status: "matched",
    matched_transaction_ids: [bankRows.find((row) => row.date === "2026-01-17")?.id],
    funding: [{
      status: "matched",
      matched_date: "2026-01-17",
      day_distance: 7,
    }],
  })

  expect(await summaryCents(shell, "2026-01")).toBe(600)
  expect((await get<{ problems: unknown[] }>(shell, "/api/paypal/problems")).problems).toEqual([])
})

test("equidistant funding candidates stay unresolved while a missing counterpart is only pending", async ({ shell }) => {
  const paypal = await createPayPalAccount(shell, "Fictional PayPal tie workspace")
  const bank = await seedAccount(shell.api, shell.productionUrl, "Fictional tied-match bank")
  const { preview } = await previewPayPal(shell, paypal, [
    {
      Date: "06/15/2026", Time: "12:00:00", TimeZone: "UTC", Name: "Fictional Meadow Hardware",
      Type: "PreApproved Payment Bill User Payment", Status: "Completed", Currency: "CAD",
      Amount: "-11.00", Fees: "0.00", Total: "-11.00",
      Balance: "89.00", "Transaction ID": "FICTIONAL-PURCHASE-5001",
    },
    {
      Date: "06/15/2026", Time: "12:00:00", TimeZone: "UTC", Name: "Fictional Meadow Hardware",
      Type: "General Card Deposit", Status: "Completed", Currency: "CAD",
      Amount: "11.00", Fees: "0.00", Total: "11.00",
      Balance: "100.00", "Transaction ID": "FICTIONAL-FUNDING-5001",
    },
    {
      Date: "06/15/2026", Time: "16:00:00", TimeZone: "UTC", Name: "Fictional Orchard Goods",
      Type: "PreApproved Payment Bill User Payment", Status: "Completed", Currency: "CAD",
      Amount: "-7.00", Fees: "0.00", Total: "-7.00",
      Balance: "93.00", "Transaction ID": "FICTIONAL-PURCHASE-5002",
    },
    {
      Date: "06/15/2026", Time: "16:00:00", TimeZone: "UTC", Name: "Fictional Orchard Goods",
      Type: "General Card Deposit", Status: "Completed", Currency: "CAD",
      Amount: "7.00", Fees: "0.00", Total: "7.00",
      Balance: "100.00", "Transaction ID": "FICTIONAL-FUNDING-5002",
    },
  ])
  await commitPayPal(shell, preview)

  await importBankRows(shell, bank, [
    { date: "2026-06-14", description: "Fictional PayPal tie earlier leg", amount: "-11.00" },
    { date: "2026-06-16", description: "Fictional PayPal tie later leg", amount: "-11.00" },
  ])
  const rows = await ledgerRows(shell)
  const merchants = rows.filter((row) => row.account === paypal.name)
  const bankRows = rows.filter((row) => row.account === bank.name)
  expect(merchants).toHaveLength(2)
  expect(bankRows).toHaveLength(2)
  for (const merchant of merchants) await assignReportCategory(shell, merchant)
  for (const candidate of bankRows) await classifyPayPalTransfer(shell, candidate)
  const classified = await ledgerRows(shell)
  expect(classified.filter((row) => row.account === bank.name)
    .every((row) => row.paypal_transfer_status !== "matched")).toBe(true)
  const tiedGroup = preview.groups.find((group) => group.description === "Fictional Meadow Hardware")
  const pendingGroup = preview.groups.find((group) => group.description === "Fictional Orchard Goods")
  expect(tiedGroup).toBeDefined()
  expect(pendingGroup).toBeDefined()
  expect(await paypalGroup(shell, tiedGroup!.id)).toMatchObject({
    funding_status: "unresolved",
    matched_transaction_ids: [],
    funding: [{ status: "unresolved", matched_transaction_id: null }],
  })
  expect(await paypalGroup(shell, pendingGroup!.id)).toMatchObject({
    funding_status: "pending",
    matched_transaction_ids: [],
    funding: [{ status: "pending", matched_transaction_id: null }],
  })

  const problems = await get<{ problems: Array<{ id: string; reason: string; source_rows: number[] }> }>(
    shell,
    "/api/paypal/problems",
  )
  expect(problems.problems).toHaveLength(1)
  expect(problems.problems[0].reason).toEqual(expect.any(String))
  expect(problems.problems[0].source_rows.length).toBeGreaterThan(0)
  expect(await summaryCents(shell, "2026-06")).toBe(4000)
})

test("foreign refund offsets its actual CAD amount and date despite a denied withdrawal", async ({ shell }) => {
  const paypal = await createPayPalAccount(shell, "Fictional PayPal refund workspace")
  const { preview } = await previewPayPal(shell, paypal, [
    {
      Date: "01/20/2026", Time: "09:30:00", TimeZone: "UTC", Name: "Fictional Alpine Outfitters",
      Type: "PreApproved Payment Bill User Payment", Status: "Completed", Currency: "USD",
      Amount: "-12.00", Fees: "0.00", Total: "-12.00",
      Balance: "88.00", "Transaction ID": "FICTIONAL-PURCHASE-6001", "Item Title": "Fictional jacket",
    },
    {
      Date: "01/20/2026", Time: "09:30:00", TimeZone: "UTC", Name: "Currency Conversion",
      Type: "General Currency Conversion", Status: "Completed", Currency: "CAD",
      Amount: "-16.20", Fees: "0.00", Total: "-16.20",
      Balance: "71.80", "Transaction ID": "FICTIONAL-PURCHASE-CAD-CONVERSION-6001",
    },
    {
      Date: "01/20/2026", Time: "09:30:00", TimeZone: "UTC", Name: "Currency Conversion",
      Type: "General Currency Conversion", Status: "Completed", Currency: "USD",
      Amount: "12.00", Fees: "0.00", Total: "12.00",
      Balance: "83.80", "Transaction ID": "FICTIONAL-PURCHASE-USD-CONVERSION-6001",
    },
    {
      Date: "01/20/2026", Time: "09:30:00", TimeZone: "UTC", Name: "Fictional Alpine Outfitters",
      Type: "General Card Deposit", Status: "Completed", Currency: "CAD",
      Amount: "16.20", Fees: "0.00", Total: "16.20",
      Balance: "100.00", "Transaction ID": "FICTIONAL-PURCHASE-FUNDING-6001",
    },
    {
      Date: "03/02/2026", Time: "15:45:00", TimeZone: "UTC", Name: "Fictional Alpine Outfitters",
      Type: "Payment Refund", Status: "Completed", Currency: "USD",
      Amount: "12.00", Fees: "0.00", Total: "12.00",
      Balance: "82.00", "Transaction ID": "FICTIONAL-REFUND-6001", "Item Title": "Fictional jacket",
    },
    {
      Date: "03/02/2026", Time: "15:45:00", TimeZone: "UTC", Name: "Currency Conversion",
      Type: "General Currency Conversion", Status: "Completed", Currency: "USD",
      Amount: "-12.00", Fees: "0.00", Total: "-12.00",
      Balance: "70.00", "Transaction ID": "FICTIONAL-REFUND-USD-CONVERSION-6001",
    },
    {
      Date: "03/02/2026", Time: "15:45:00", TimeZone: "UTC", Name: "Currency Conversion",
      Type: "General Currency Conversion", Status: "Completed", Currency: "CAD",
      Amount: "17.45", Fees: "0.00", Total: "17.45",
      Balance: "87.45", "Transaction ID": "FICTIONAL-REFUND-CAD-CONVERSION-6001",
    },
    {
      Date: "03/02/2026", Time: "15:45:00", TimeZone: "UTC", Name: "Fictional bank withdrawal",
      Type: "User Initiated Withdrawal", Status: "Pending", Currency: "CAD",
      Amount: "-17.45", Fees: "0.00", Total: "-17.45",
      Balance: "70.00", "Transaction ID": "FICTIONAL-WITHDRAWAL-6001",
    },
    {
      Date: "03/04/2026", Time: "08:10:00", TimeZone: "UTC", Name: "Fictional bank withdrawal",
      Type: "Reversal of ACH Withdrawal Transaction", Status: "Denied", Currency: "CAD",
      Amount: "17.45", Fees: "0.00", Total: "17.45",
      Balance: "87.45", "Transaction ID": "FICTIONAL-WITHDRAWAL-6001",
    },
    {
      Date: "03/04/2026", Time: "08:10:00", TimeZone: "UTC", Name: "Fictional bank withdrawal",
      Type: "Reversal of ACH Deposit", Status: "Completed", Currency: "CAD",
      Amount: "-17.45", Fees: "0.00", Total: "-17.45",
      Balance: "70.00", "Transaction ID": "FICTIONAL-DEPOSIT-REVERSAL-6001",
    },
  ])

  expect(preview.counts).toMatchObject({ purchases: 1, refunds: 1, unresolved: 0 })
  const refund = preview.groups.find((group) => group.kind === "refund")
  expect(refund).toMatchObject({
    date: "2026-03-02",
    status: "resolved",
    amount_cents: 1745,
    source_rows: [6, 7, 8, 9],
  })
  expect(preview.groups.find((group) => group.kind === "purchase")).toMatchObject({
    date: "2026-01-20",
    amount_cents: -1620,
    source_rows: [2, 3, 4, 5],
  })
  await commitPayPal(shell, preview)

  let rows = await ledgerRows(shell)
  const purchase = rows.find((row) => row.account === paypal.name && row.amount_cents === -1620)
  let refundRow = rows.find((row) => row.account === paypal.name && row.amount_cents === 1745)
  expect(purchase).toBeDefined()
  expect(refundRow).toBeDefined()
  await assignReportCategory(shell, purchase!)
  rows = await ledgerRows(shell)
  refundRow = rows.find((row) => row.account === paypal.name && row.amount_cents === 1745)
  expect(refundRow).toBeDefined()
  await assignReportCategory(shell, refundRow!)

  expect(await summaryCents(shell, "2026-01")).toBe(1620)
  expect(await summaryCents(shell, "2026-03")).toBe(-1745)
  expect(await summaryCents(shell, "")).toBe(-125)
})

test("overlapping PayPal exports merge a funding status change without duplicating the purchase or dropping source evidence", async ({ shell }) => {
  const account = await createPayPalAccount(shell, "Fictional PayPal overlap workspace")
  const purchase: PayPalCsvRow = {
    Date: "07/08/2026", Time: "11:20:00", TimeZone: "UTC", Name: "Fictional Willow Stationery",
    Type: "PreApproved Payment Bill User Payment", Status: "Completed", Currency: "CAD",
    Amount: "-9.60", Fees: "0.00", Total: "-9.60",
    Balance: "90.40", "Transaction ID": "FICTIONAL-PURCHASE-7001", "Item Title": "Fictional pens",
  }
  const pendingFunding: PayPalCsvRow = {
    Date: "07/08/2026", Time: "11:20:00", TimeZone: "UTC", Name: "Fictional Willow Stationery",
    Type: "Bank Deposit to PP Account ", Status: "Pending", Currency: "CAD",
    Amount: "9.60", Fees: "0.00", Total: "9.60",
    Balance: "100.00", "Transaction ID": "FICTIONAL-FUNDING-7001",
  }
  const completedFunding: PayPalCsvRow = {
    ...pendingFunding,
    Type: "General Card Deposit",
    Status: "Completed",
  }
  const first = await previewPayPal(shell, account, [purchase, pendingFunding])
  expect(first.preview.groups).toHaveLength(1)
  expect(first.preview.groups[0]).toMatchObject({ kind: "purchase", status: "resolved", source_rows: [2, 3] })
  await commitPayPal(shell, first.preview)
  const firstStatus = await get<{ import_id: number | null; group_ids: string[] }>(
    shell,
    `/api/imports/status?account_id=${account.id}&digest=${digest(account.name, first.source)}`,
  )
  expect(firstStatus.import_id).toEqual(expect.any(Number))

  const second = await previewPayPal(shell, account, [purchase, completedFunding])
  expect(second.preview.already_imported).toBe(false)
  expect(second.preview.groups).toHaveLength(1)
  expect(second.preview.groups[0]).toMatchObject({ kind: "purchase", status: "resolved" })
  await commitPayPal(shell, second.preview)
  const secondStatus = await get<{ import_id: number | null; group_ids: string[] }>(
    shell,
    `/api/imports/status?account_id=${account.id}&digest=${digest(account.name, second.source)}`,
  )
  expect(secondStatus.import_id).toEqual(expect.any(Number))
  expect(secondStatus.import_id).not.toBe(firstStatus.import_id)
  expect(secondStatus.group_ids).toEqual(firstStatus.group_ids)

  const transactions = await ledgerRows(shell)
  expect(transactions.filter((row) =>
    row.account === account.name && row.description === "Fictional Willow Stationery" &&
    row.amount_cents === -960,
  )).toHaveLength(1)
  const group = await get<PayPalGroup & { rows: Array<SourceRow & { import_id: number }> }>(
    shell,
    `/api/paypal/groups?id=${encodeURIComponent(firstStatus.group_ids[0])}`,
  )
  expect(group.rows).toHaveLength(4)
  expect(new Set(group.rows.map((row) => row.import_id))).toEqual(
    new Set([firstStatus.import_id, secondStatus.import_id]),
  )
  expect(group.rows.map((row) => row.source_row)).toEqual([2, 3, 2, 3])
  expect(group.rows.map((row) => row.values[5])).toEqual(["Completed", "Pending", "Completed", "Completed"])
})
