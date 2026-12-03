import { spawnSync } from "node:child_process"
import { test, expect } from "./fixtures"
import {
  dashboard, getJson, operationId, post, postJson, savedTransactions, saveBudget, seedPlanningRows,
  type BudgetSnapshot, type PlanningWorkspace,
} from "./planning-helpers"

type Manifest = {
  format_version: number; schema_version: number; sha256: string; size_bytes: number
  created_at: string; table_counts: Record<string, number>
}
type Backup = { manifest: Manifest; download_token: string; filename: string }
type Preview = { preview_token: string; manifest: Manifest; target_schema_version: number; migration_required: boolean }
type Restore = {
  status: string
  receipt: { operation_id: string; workspace_id: string; manifest: Manifest; recovery_backup_available: boolean }
}

async function createPackage(shell: PlanningWorkspace) {
  const backup = await postJson<Backup>(shell, "/api/backups", {})
  expect(backup.manifest).toMatchObject({ format_version: 1 })
  expect(backup.manifest.schema_version).toBeGreaterThan(0)
  expect(backup.manifest.sha256).toMatch(/^[a-f0-9]{64}$/)
  expect(backup.manifest.size_bytes).toBeGreaterThan(0)
  expect(Number.isNaN(Date.parse(backup.manifest.created_at))).toBe(false)
  expect(backup.download_token).toMatch(/^[a-f0-9]+$/)
  const response = await shell.api.get(`${shell.productionUrl}/api/backups/download?token=${backup.download_token}`)
  expect(response.ok(), await response.text()).toBe(true)
  expect(response.headers()["content-disposition"]).toContain("attachment")
  return { backup, bytes: await response.body() }
}

function alteredPackage(bytes: Buffer, kind: "checksum" | "newer" | "unsafe") {
  const result = spawnSync("python3", ["-c", `
import base64,hashlib,io,json,sqlite3,sys,zipfile
kind=sys.argv[1]
archive=zipfile.ZipFile(io.BytesIO(base64.b64decode(sys.stdin.read())))
manifest=json.loads(archive.read('manifest.json'))
database=archive.read('ledger.sqlite')
if kind=='checksum':
    manifest['sha256']='0'*64
if kind=='newer':
    db=sqlite3.connect(':memory:')
    db.deserialize(database)
    db.execute('PRAGMA user_version=999999')
    database=db.serialize()
    db.close()
    manifest['schema_version']=999999
    manifest['sha256']=hashlib.sha256(database).hexdigest()
    manifest['size_bytes']=len(database)
output=io.BytesIO()
with zipfile.ZipFile(output,'w',compression=zipfile.ZIP_STORED) as archive:
    archive.writestr('manifest.json',json.dumps(manifest))
    archive.writestr('../ledger.sqlite' if kind=='unsafe' else 'ledger.sqlite',database)
sys.stdout.write(base64.b64encode(output.getvalue()).decode())
`, kind], { input: bytes.toString("base64"), encoding: "utf8" })
  expect(result.status, result.stderr).toBe(0)
  return result.stdout
}

test("verified backup restores fictional ledger, budget and source evidence and retains exact status outside database replacement", async ({ shell }) => {
  const [original] = await seedPlanningRows(shell, [
    { date: "2026-11-01", description: "Fictional backed-up meal", amount: "-1.23", category: "Dining" },
  ])
  await saveBudget(shell, "2027-01", 0, { Dining: 1000 })
  const before = await savedTransactions(shell)
  const originalSource = await getJson(shell, `/api/transactions/source?id=${original.id}`)
  const oldDashboard = await dashboard(shell, "2026-11")
  const oldWorkspace = await getJson<{ workspace_id: string }>(shell, "/api/workspace")
  const { backup, bytes } = await createPackage(shell)
  expect(backup.manifest.table_counts.transactions).toBe(1)
  await seedPlanningRows(shell, [
    { date: "2026-11-02", description: "Fictional post-backup expense", amount: "-4.56", category: "Other" },
  ])
  await saveBudget(shell, "2027-01", 1, { Dining: 2000 })
  const mutated = await savedTransactions(shell)
  const preview = await postJson<Preview>(shell, "/api/restore/preview", { package_base64: bytes.toString("base64") })
  expect(preview.manifest).toEqual(backup.manifest)
  expect(preview.migration_required).toBe(false)
  expect(await savedTransactions(shell)).toEqual(mutated)
  const operation = operationId()
  const result = await postJson<Restore>(shell, "/api/restore", {
    preview_token: preview.preview_token, operation_id: operation, confirm: true,
  })
  expect(result).toMatchObject({
    status: "saved", receipt: { operation_id: operation, manifest: backup.manifest, recovery_backup_available: true },
  })
  expect(result.receipt.workspace_id).not.toBe(oldWorkspace.workspace_id)
  expect(await savedTransactions(shell)).toEqual(before)
  expect(await getJson(shell, `/api/transactions/source?id=${original.id}`)).toEqual(originalSource)
  expect(await getJson<BudgetSnapshot>(shell, "/api/budgets?month=2027-01"))
    .toMatchObject({ revision: 1, category_targets: { Dining: 1000 } })
  const stale = await shell.api.post(`${shell.productionUrl}/api/budgets`, {
    headers: { Origin: shell.productionUrl, "X-Money-Workspace": oldWorkspace.workspace_id },
    data: { month: "2027-01", expected_revision: 1, operation_id: operationId(), planned_income_cents: null, category_targets: { Dining: 9999 } },
  })
  expect(stale.status()).toBe(409)
  const stalePage = await shell.api.get(`${shell.productionUrl}/api/dashboard/transactions?${new URLSearchParams({
    month: "2026-11", snapshot_id: oldDashboard.snapshot_id,
  })}`)
  expect(stalePage.status()).toBe(409)
  await shell.restartBackend()
  expect(await getJson(shell, `/api/restore/status?operation_id=${operation}`)).toEqual(result)
  expect(await savedTransactions(shell)).toEqual(before)
})

test("invalid, truncated, checksum-mismatched, unsafe and newer-schema packages never partially replace current data", async ({ shell }) => {
  await seedPlanningRows(shell, [
    { date: "2026-11-01", description: "Fictional protected expense", amount: "-1.23", category: "Dining" },
  ])
  const before = await savedTransactions(shell)
  const workspace = await getJson(shell, "/api/workspace")
  const { bytes } = await createPackage(shell)
  const uploads = [
    "not valid base64",
    Buffer.from("fictional not a backup").toString("base64"),
    bytes.subarray(0, Math.floor(bytes.length / 2)).toString("base64"),
    ...(["checksum", "newer", "unsafe"] as const).map(kind => alteredPackage(bytes, kind)),
  ]
  for (const package_base64 of uploads) {
    const response = await post(shell, "/api/restore/preview", { package_base64 })
    expect(response.status()).toBe(400)
    expect(await savedTransactions(shell)).toEqual(before)
    expect(await getJson(shell, "/api/workspace")).toEqual(workspace)
  }
})

test("restore requires explicit confirmation and a preview bound to the unchanged current ledger", async ({ shell }) => {
  await seedPlanningRows(shell, [
    { date: "2026-11-01", description: "Fictional restore baseline", amount: "-1.23", category: "Dining" },
  ])
  const { bytes } = await createPackage(shell)
  const preview = await postJson<Preview>(shell, "/api/restore/preview", { package_base64: bytes.toString("base64") })
  const unconfirmed = await post(shell, "/api/restore", {
    preview_token: preview.preview_token, operation_id: operationId(), confirm: false,
  })
  expect(unconfirmed.status()).toBe(400)
  await seedPlanningRows(shell, [
    { date: "2026-11-02", description: "Fictional write after restore preview", amount: "-4.56", category: "Other" },
  ])
  const current = await savedTransactions(shell)
  const response = await post(shell, "/api/restore", {
    preview_token: preview.preview_token, operation_id: operationId(), confirm: true,
  })
  expect(response.status()).toBe(409)
  expect(await savedTransactions(shell)).toEqual(current)
})
