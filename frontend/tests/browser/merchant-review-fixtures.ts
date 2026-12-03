import { spawn, execFileSync } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { test as base, expect } from "@playwright/test"

type Row = {
  country: string; description: string; location: string
  merchant_id?: string; merchant_group_id?: string; label_status?: string
}
type Place = {
  name: string; country: string; locality?: string; address?: string
  business?: string; names?: Record<string, string>
}
export type MerchantFixture = { rows: Row[]; index?: Place[] | null }
export const fictionalRows: Row[] = [
  { country: "CA", description: "Fictional billing text 42", location: "Fictional Town" },
  { country: "CA", description: "Fictional billing text 42", location: "Fictional Town" },
  { country: "CA", description: "Fictional unlinked billing 8", location: "Fictional Town" },
  { country: "CA", description: "Fictional mixed-label transaction", location: "Fictional Town",
    merchant_id: "overture:fictional-10", merchant_group_id: "overture:fictional-10", label_status: "confirmed" },
  { country: "CA", description: "Fictional mixed-label transaction", location: "Fictional Town" },
  { country: "JP", description: "Sapporo Mart", location: "Fictional Sapporo" },
]
export const fictionalIndex: Place[] = Array.from({ length: 11 }, (_, index) => ({
  name: index === 10 ? "Zephyr Grocer" : `Fictional Merchant ${index + 1}`,
  country: "CA", locality: `Fictional locality ${index + 1}`,
  address: `${index + 1} Fictional Lane`, business: "grocery",
})).concat([
  { name: "Mistral Pharmacy", country: "CA", locality: "Fictional locality 12", address: "12 Fictional Lane", business: "pharmacy" },
  { name: "架空食品店", country: "JP", locality: "Fictional Sapporo", address: "Fictional address", business: "grocery",
    names: { primary: "架空食品店", common: "Sapporo Mart" } } as Place,
])

export const test = base.extend<{ merchantConfig: MerchantFixture | null; merchantUrl: string }>({
  merchantConfig: [{ rows: fictionalRows, index: fictionalIndex }, { option: true }],
  merchantUrl: async ({ merchantConfig }, runFixture) => {
    const root = resolve(import.meta.dirname, "../../..")
    const directory = await mkdtemp(resolve(tmpdir(), "money-merchant-"))
    let output = ""
    if (merchantConfig) {
      execFileSync("python3", [resolve(root, "frontend/tests/support/merchant_review_fixture.py"), directory, JSON.stringify(merchantConfig)],
        { cwd: root, env: { ...process.env, PYTHONPATH: root } })
    }
    const child = spawn("python3", [
      "-m", "money.server", "--db", resolve(directory, "ledger.sqlite"),
      "--port", "0", "--web-root", resolve(process.env.MONEY_TEST_WEB_ROOT ?? resolve(root, "frontend/dist")),
      ...(merchantConfig ? ["--review-labels", resolve(directory, "review.csv"), "--review-db", resolve(directory, "review.sqlite")] : []),
      ...(merchantConfig?.index ? ["--merchant-index", resolve(directory, "index.sqlite")] : []),
    ], { cwd: root, env: { ...process.env, PYTHONPATH: root } })
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString() })
    child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString() })
    try {
      let url = ""
      for (let attempt = 0; attempt < 120; attempt++) {
        url = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] ?? ""
        if (url) break
        await delay(50)
      }
      if (!url) throw new Error(`Fictional merchant fixture did not start: ${output}`)
      await runFixture(url)
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGTERM")
        await Promise.race([
          new Promise<void>(done => child.once("exit", () => done())),
          delay(3000).then(() => { child.kill("SIGKILL") }),
        ])
      }
      await rm(directory, { recursive: true, force: true })
    }
  },
})
export { expect }
