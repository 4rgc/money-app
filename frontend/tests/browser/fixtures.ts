import { execFile, spawn, type ChildProcess } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, resolve } from "node:path"
import { createConnection } from "node:net"
import { createServer, type Server } from "node:http"
import { setTimeout as delay } from "node:timers/promises"
import { promisify, stripVTControlCharacters } from "node:util"
import { expect, test as base, type APIRequestContext, type Page } from "@playwright/test"

export type Shell = {
  page: Page
  api: APIRequestContext
  productionUrl: string
  developmentUrl: string
  startDevelopment(apiOrigin?: string | null): Promise<void>
  startStaticPreview(): Promise<string>
  restartBackend(): Promise<void>
  seedTransaction(): Promise<unknown>
  seedReviewTransactions(descriptions: string[]): Promise<void>
  setModelOffline(offline: boolean): void
  seedLegacyPayPal(missingCAD?: boolean): Promise<string>
  seedExchangeRates(gap?: boolean): Promise<void>
  seedInbox(): Promise<void>
}

async function waitFor(pattern: RegExp, output: () => string): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const match = output().match(pattern)
    if (match) return match[1]
    await delay(50)
  }
  throw new Error(`Local test server did not start: ${output().slice(-1000)}`)
}

async function stop(child: ChildProcess) {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM")
    await Promise.race([
      new Promise<void>((resolveExit) => child.once("exit", () => resolveExit())),
      delay(3000).then(() => { child.kill("SIGKILL") }),
    ])
  }
}

async function waitForPort(port: number, output: () => string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const connected = await new Promise<boolean>((resolveConnection) => {
      const connection = createConnection({ host: "127.0.0.1", port })
      connection.once("connect", () => { connection.destroy(); resolveConnection(true) })
      connection.once("error", () => resolveConnection(false))
    })
    if (connected) return
    await delay(50)
  }
  throw new Error(`Local test server did not start: ${output().slice(-1000)}`)
}

export const test = base.extend<{ shell: Shell; sampleDescriptions: string[] | null }>({
  sampleDescriptions: [null, { option: true }],
  shell: [async ({ page, request, sampleDescriptions }, runFixture) => {
    const directory = await mkdtemp(resolve(tmpdir(), "money-shell-"))
    const root = resolve(import.meta.dirname, "../../..")
    const children: ChildProcess[] = []
    let modelServer: Server | undefined
    let modelOffline = false
    let backendOutput = ""
    try {
      modelServer = createServer(async (request, response) => {
        if (modelOffline) {
          response.writeHead(503, { "Content-Type": "application/json" })
          response.end(JSON.stringify({ error: "fictional local model unavailable" }))
          return
        }
        const chunks: Buffer[] = []
        for await (const chunk of request) chunks.push(Buffer.from(chunk))
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { prompt?: string }
        const prompt = body.prompt ?? ""
        const evidence = prompt.match(/"description":\s*"([^"]*)"/)?.[1] ?? ""
        if (prompt.includes("Decision: type.")) {
          const symbol = /transfer/i.test(evidence) ? "C" : "A"
          response.writeHead(200, { "Content-Type": "application/json" })
          response.end(JSON.stringify({ choices: [{ text: symbol }] }))
          return
        }
        const category = /grocery|presto/i.test(evidence) ? "Groceries"
          : /coffee|cafe/i.test(evidence) ? "Dining"
            : "Other"
        const categories = ["Dining", "Home", "Health", "Entertainment", "Groceries", "Transportation", "Shopping", "Utilities", "Other", "insufficient"]
        const symbols = "ABCDEFGHIJ"
        const chosen = categories.indexOf(category)
        const top_logprobs = categories.map((_, index) => ({
          token: symbols[index],
          logprob: index === chosen ? -0.01 : -8,
        }))
        response.writeHead(200, { "Content-Type": "application/json" })
        response.end(JSON.stringify({
          choices: [{ text: symbols[chosen], logprobs: { content: [{ top_logprobs }] } }],
        }))
      })
      await new Promise<void>((resolveListen) => modelServer?.listen(0, "127.0.0.1", resolveListen))
      const modelAddress = modelServer.address()
      if (!modelAddress || typeof modelAddress === "string") throw new Error("Fictional model stub did not bind.")
      if (sampleDescriptions) {
        const quote = (value: string) => `"${value.replaceAll('"', '""')}"`
        const rows = sampleDescriptions.map((description, index) =>
          [`sample-${String(index + 1).padStart(5, "0")}`, description, "", "CA", "", ""].map(quote).join(","))
        await writeFile(resolve(directory, "fictional-samples.csv"),
          ["evidence_id,description,location,country,source_type,amount_direction", ...rows].join("\n"),
          { mode: 0o600 })
      }
      const startBackend = (port: string) => {
        backendOutput = ""
        const child = spawn("python3", [
          "-m", "money.server", "--db", resolve(directory, "fictional.sqlite"),
          "--port", port, "--web-root", resolve(process.env.MONEY_TEST_WEB_ROOT ?? resolve(root, "frontend/dist")),
          "--category-endpoint", `http://127.0.0.1:${modelAddress.port}/v1/completions`,
          ...(sampleDescriptions ? ["--categorization-samples", resolve(directory, "fictional-samples.csv")] : []),
        ], { cwd: root, env: { ...process.env, PYTHONPATH: root } })
        children.push(child)
        child.stdout?.on("data", (chunk: Buffer) => { backendOutput += chunk.toString() })
        child.stderr?.on("data", (chunk: Buffer) => { backendOutput += chunk.toString() })
        return child
      }
      let backend = startBackend("0")
      const backendPort = await waitFor(/http:\/\/127\.0\.0\.1:(\d+)/, () => backendOutput)
      const productionUrl = `http://127.0.0.1:${backendPort}`
      const api = request
      const seedReviewTransactions = async (descriptions: string[]) => {
        const csv = [
          "Date,Description,Amount",
          ...descriptions.map((description, index) => `2026-01-${String((index % 27) + 1).padStart(2, "0")},${description},-${(4.25 + index / 100).toFixed(2)}`),
        ].join("\n")
        const response = await api.post(`${productionUrl}/api/preview`, {
          headers: { "Content-Type": "application/json", Origin: productionUrl },
          data: {
            source: csv, account: "Fictional checking",
            mapping: { date: "Date", description: "Description", amount: "Amount", date_format: "%Y-%m-%d", expense_positive: false },
          },
        })
        const data = await response.json() as { token: string; rows: unknown[] }
        const committed = await api.post(`${productionUrl}/api/commit`, {
          headers: { "Content-Type": "application/json", Origin: productionUrl },
          data: { token: data.token, selected: data.rows.map((_, index) => index) },
        })
        if (!committed.ok()) throw new Error("Fictional API seed failed")
      }
      await runFixture({
        page, api, productionUrl, developmentUrl: "http://127.0.0.1:43118",
        async seedLegacyPayPal(missingCAD = false) {
          const result = await promisify(execFile)("python3", [
            resolve(root, "frontend/tests/support/seed_legacy_paypal.py"), resolve(directory, "fictional.sqlite"),
            ...(missingCAD ? ["missing-cad"] : []),
          ], { cwd: root, env: { ...process.env, PYTHONPATH: [root, resolve(root, "tests")].join(delimiter) } })
          const identifier = result.stdout.trim()
          if (!/^[a-f0-9]{64}$/.test(identifier)) throw new Error("Fictional legacy PayPal seed did not return a group ID.")
          return identifier
        },
        async seedInbox() {
          await promisify(execFile)("python3", [
            resolve(root, "frontend/tests/support/seed_inbox.py"), resolve(directory, "fictional.sqlite"),
          ], { cwd: root, env: { ...process.env, PYTHONPATH: [root, resolve(root, "tests")].join(delimiter) } })
        },
        async seedExchangeRates(gap = false) {
          await promisify(execFile)("python3", [
            resolve(root, "frontend/tests/support/seed_exchange_rates.py"), resolve(directory, "fictional.sqlite"),
            ...(gap ? ["gap"] : []),
          ], { cwd: root, env: { ...process.env, PYTHONPATH: [root, resolve(root, "tests")].join(delimiter) } })
        },
        async restartBackend() {
          await stop(backend)
          backend = startBackend(backendPort)
          await waitFor(/http:\/\/127\.0\.0\.1:(\d+)/, () => backendOutput)
          await waitForPort(Number(backendPort), () => backendOutput)
        },
        async startDevelopment(apiOrigin = productionUrl) {
          const viteEnv = { ...process.env }
          if (apiOrigin === null) delete viteEnv.MONEY_API_ORIGIN
          else viteEnv.MONEY_API_ORIGIN = apiOrigin
          const vite = spawn("npm", ["run", "dev", "--", "--host", "127.0.0.1"], {
            cwd: resolve(root, "frontend"),
            env: viteEnv,
          })
          children.push(vite)
          let viteOutput = ""
          vite.stdout?.on("data", (chunk: Buffer) => { viteOutput += chunk.toString() })
          vite.stderr?.on("data", (chunk: Buffer) => { viteOutput += chunk.toString() })
          await waitForPort(43118, () => viteOutput, 15000)
        },
        async startStaticPreview() {
          const preview = spawn("npm", ["run", "preview", "--", "--port", "0", "--strictPort",
            ...(process.env.MONEY_TEST_WEB_ROOT ? ["--outDir", process.env.MONEY_TEST_WEB_ROOT] : []),
          ], {
            cwd: resolve(root, "frontend"),
            env: { ...process.env, MONEY_API_ORIGIN: productionUrl },
          })
          children.push(preview)
          let output = ""
          preview.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString() })
          preview.stderr?.on("data", (chunk: Buffer) => { output += chunk.toString() })
          const port = await waitFor(/http:\/\/127\.0\.0\.1:(\d+)/, () => stripVTControlCharacters(output))
          return `http://127.0.0.1:${port}`
        },
        async seedTransaction() {
          await seedReviewTransactions(["Fictional coffee"])
          return (await (await api.get(`${productionUrl}/api/transactions`)).json())[0]
        },
        setModelOffline(offline) { modelOffline = offline },
        seedReviewTransactions,
      })
    } finally {
      for (const child of children.reverse()) await stop(child)
      if (modelServer?.listening) await new Promise<void>((resolveClose, rejectClose) =>
        modelServer?.close((error) => error ? rejectClose(error) : resolveClose()))
      await rm(directory, { recursive: true, force: true })
    }
  }, { timeout: 60_000 }],
})

export { expect }
