#!/usr/bin/env node
// Drives a local app instance on fictional data so agents can prove a change before merge.
// Usage: node scripts/control.mjs <command> [options]; run without a command for help.
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const root = resolve(import.meta.dirname, "..")
const workDir = resolve(root, ".scratch/control")
const stateFile = resolve(workDir, "state.json")
const dbPath = resolve(workDir, "fictional.sqlite")

const help = `control: run and check the app on fictional data

  doctor                         check runtimes, dependencies, hooks and the dev server
  dev [--fresh] [--seed] [--port N]
                                 start the server on .scratch/control/fictional.sqlite, or reuse it
  seed                           import examples/sample.csv into "Fictional checking"
  stop                           stop the dev server
  request METHOD PATH [--data JSON] [--contains TEXT] [--dump FILE]
                                 same-origin JSON request; --contains fails unless the body has TEXT
  execute --code-file FILE       run a Python fixture with the dev database path as its argument
  browse --path HASH [--record] [--screenshot FILE]
                                 open the screen in Chromium; --record saves a video
  map [ROUTE] | map --check      print a screen's notes, or check docs/feature-map.md against the code
  health [--sha SHA]             confirm the server answers and runs the expected commit

Add --json to any command for machine-readable output.`

const args = process.argv.slice(2)
const command = args.shift()
const flag = (name) => {
  const index = args.indexOf(name)
  if (index === -1) return undefined
  const value = args[index + 1]
  args.splice(index, value === undefined || value.startsWith("--") ? 1 : 2)
  return value === undefined || value.startsWith("--") ? true : value
}
const asJson = flag("--json") === true
const out = (result) => {
  if (asJson) console.log(JSON.stringify(result))
  else for (const [key, value] of Object.entries(result)) console.log(`${key}: ${typeof value === "object" ? JSON.stringify(value) : value}`)
}
const die = (message, extra = {}) => {
  if (asJson) console.log(JSON.stringify({ ok: false, error: message, ...extra }))
  else console.error(`control: ${message}`)
  process.exit(1)
}

const readState = () => (existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : null)
const head = () => execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim()

async function alive(origin) {
  try {
    const response = await fetch(`${origin}/api/workspace`, { signal: AbortSignal.timeout(2000) })
    return response.ok
  } catch {
    return false
  }
}

async function requireServer() {
  const state = readState()
  if (!state || !(await alive(state.origin))) die("no dev server; run `node scripts/control.mjs dev`")
  return state
}

async function call(origin, method, path, data) {
  const init = { method, headers: { Origin: origin }, redirect: "error" }
  if (data !== undefined) {
    init.headers["Content-Type"] = "application/json"
    init.body = typeof data === "string" ? data : JSON.stringify(data)
  }
  const response = await fetch(`${origin}${path}`, init)
  const bytes = Buffer.from(await response.arrayBuffer())
  return { status: response.status, bytes, body: bytes.toString("utf8") }
}

const commands = {
  async doctor() {
    const checks = []
    const check = (name, ok, fix) => checks.push({ name, ok, ...(ok ? {} : { fix }) })
    const python = (() => {
      try {
        return execFileSync("python3", ["-c", "import sys;print('%d.%d'%sys.version_info[:2])"], { encoding: "utf8" }).trim()
      } catch {
        return null
      }
    })()
    const [major, minor] = (python ?? "0.0").split(".").map(Number)
    check(`python ${python ?? "missing"}`, major === 3 && minor >= 11, "install Python 3.11 or newer")
    check(`node ${process.versions.node}`, Number(process.versions.node.split(".")[0]) >= 24, "install Node 24 (see .nvmrc)")
    check("root node_modules", existsSync(resolve(root, "node_modules/@playwright/test")), "npm ci")
    check("frontend node_modules", existsSync(resolve(root, "frontend/node_modules/vite")), "npm ci --prefix frontend")
    check("frontend build", existsSync(resolve(root, "frontend/dist/index.html")), "npm run build --prefix frontend (dev falls back to web/)")
    let hooks = ""
    try {
      hooks = execFileSync("git", ["config", "core.hooksPath"], { cwd: root, encoding: "utf8" }).trim()
    } catch {}
    check("git hooks", hooks === ".githooks", "git config core.hooksPath .githooks")
    const state = readState()
    check(`dev server ${state?.origin ?? "not started"}`, state ? await alive(state.origin) : true, "node scripts/control.mjs dev --fresh")
    const ok = checks.every((item) => item.ok)
    if (asJson) console.log(JSON.stringify({ ok, checks }))
    else for (const item of checks) console.log(`${item.ok ? "ok  " : "FAIL"} ${item.name}${item.ok ? "" : `: ${item.fix}`}`)
    if (!ok) process.exit(1)
  },

  async dev() {
    const fresh = flag("--fresh") === true
    const seed = flag("--seed") === true
    const port = flag("--port") ?? "0"
    const state = readState()
    if (state && (await alive(state.origin))) {
      if (!fresh) {
        if (seed) await commands.seed()
        return out({ ok: true, origin: state.origin, reused: true, sha: state.sha })
      }
      await commands.stop(true)
    }
    if (fresh) rmSync(workDir, { recursive: true, force: true })
    mkdirSync(workDir, { recursive: true, mode: 0o700 })
    const webRoot = resolve(root, "frontend/dist")
    const log = resolve(workDir, "server.log")
    const child = spawn("python3", [
      "-m", "money.server", "--db", dbPath, "--port", String(port),
      ...(existsSync(resolve(webRoot, "index.html")) ? ["--web-root", webRoot] : []),
    ], { cwd: root, detached: true, stdio: ["ignore", openSync(log, "w"), openSync(log, "a")] })
    child.unref()
    let origin
    for (let attempt = 0; attempt < 100 && !origin; attempt++) {
      await delay(100)
      origin = readFileSync(log, "utf8").match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    }
    if (!origin || !(await alive(origin))) die("server did not start", { log: readFileSync(log, "utf8").slice(-1000) })
    writeFileSync(stateFile, JSON.stringify({ pid: child.pid, origin, sha: head(), db: dbPath }))
    if (seed) await commands.seed()
    out({ ok: true, origin, reused: false, sha: head() })
  },

  async seed() {
    const { origin } = await requireServer()
    const source = readFileSync(resolve(root, "examples/sample.csv"), "utf8")
    const preview = await call(origin, "POST", "/api/preview", {
      source,
      account: "Fictional checking",
      mapping: { date: "Date", description: "Description", amount: "Amount", date_format: "%Y-%m-%d", expense_positive: false },
    })
    if (preview.status !== 200) die(`preview failed (${preview.status})`, { body: preview.body })
    const { token, rows } = JSON.parse(preview.body)
    const commit = await call(origin, "POST", "/api/commit", { token, selected: rows.map((_, index) => index) })
    if (commit.status !== 200) die(`commit failed (${commit.status}); a fresh workspace accepts each file once`, { body: commit.body })
    if (command === "seed") out({ ok: true, imported: rows.length })
  },

  async stop(quiet = false) {
    const state = readState()
    if (state) {
      try {
        process.kill(state.pid, "SIGINT")
      } catch {}
      for (let attempt = 0; attempt < 50 && (await alive(state.origin)); attempt++) await delay(100)
      rmSync(stateFile, { force: true })
    }
    if (quiet !== true) out({ ok: true, stopped: Boolean(state) })
  },

  async request() {
    const data = flag("--data")
    const contains = flag("--contains")
    const dump = flag("--dump")
    const [method, path] = args
    if (!method || !path?.startsWith("/")) die("usage: request METHOD /path [--data JSON] [--contains TEXT]")
    const { origin } = await requireServer()
    const response = await call(origin, method.toUpperCase(), path, data)
    if (dump) writeFileSync(resolve(dump), response.bytes)
    const found = contains === undefined ? undefined : response.body.includes(contains)
    const ok = response.status < 400 && found !== false
    if (asJson) console.log(JSON.stringify({ ok, status: response.status, contains: found, body: dump ? undefined : response.body }))
    else {
      console.log(`${response.status} ${method.toUpperCase()} ${path}`)
      if (!dump) console.log(response.body.length > 4000 ? `${response.body.slice(0, 4000)}\n... (${response.body.length} bytes; use --dump)` : response.body)
      if (found === false) console.error(`control: body does not contain ${JSON.stringify(contains)}`)
    }
    if (!ok) process.exit(1)
  },

  async execute() {
    const file = flag("--code-file")
    if (typeof file !== "string") die("usage: execute --code-file FILE")
    await requireServer()
    const output = execFileSync("python3", [resolve(file), dbPath], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PYTHONPATH: [root, resolve(root, "tests")].join(":") },
    })
    out({ ok: true, output: output.trim() })
  },

  async browse() {
    const path = flag("--path") ?? "#overview"
    const record = flag("--record") === true
    const screenshot = flag("--screenshot")
    const { origin } = await requireServer()
    const { chromium } = await import("@playwright/test")
    const browser = await chromium.launch()
    const videoDir = resolve(workDir, "videos")
    const context = await browser.newContext(record ? { recordVideo: { dir: videoDir } } : {})
    const page = await context.newPage()
    const errors = []
    page.on("pageerror", (error) => errors.push(error.message))
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()))
    await page.goto(`${origin}/${path.startsWith("#") ? path : `#${path}`}`)
    await page.waitForLoadState("networkidle")
    const heading = await page.locator("h1").first().textContent().catch(() => null)
    const shot = typeof screenshot === "string" ? resolve(screenshot) : resolve(workDir, "screenshot.png")
    await page.screenshot({ path: shot, fullPage: true })
    const video = record ? await page.video()?.path() : undefined
    await context.close()
    await browser.close()
    out({ ok: errors.length === 0, path, heading, screenshot: shot, ...(video ? { video } : {}), errors })
    if (errors.length) process.exit(1)
  },

  async map() {
    const check = flag("--check") === true
    const map = readFileSync(resolve(root, "docs/feature-map.md"), "utf8")
    const routeSource = readFileSync(resolve(root, "frontend/src/app/route.ts"), "utf8")
    const routeBlock = routeSource.slice(routeSource.indexOf("export const routes"), routeSource.indexOf("} as const"))
    const screens = [...routeBlock.matchAll(/hash: "(#[a-z-]+)"/g)].map((match) => match[1])
    const server = readFileSync(resolve(root, "money/server.py"), "utf8")
    const apis = [...new Set([...server.matchAll(/'(\/api\/[a-z0-9/_.-]+)'/g)].map((match) => match[1]))]
      .filter((path) => !path.endsWith("/"))
    if (!check) {
      const name = args[0]
      const sections = map.split(/\n(?=### )/).filter((section) => section.startsWith("### "))
      const found = name ? sections.filter((section) => section.startsWith(`### ${name.startsWith("#") ? name : `#${name}`}`)) : sections
      if (!found.length) die(`no screen ${name}; screens: ${screens.join(" ")}`)
      return console.log(found.join("\n").trim())
    }
    const mappedScreens = [...map.matchAll(/^### (#[a-z-]+)$/gm)].map((match) => match[1])
    const mappedApis = [...map.matchAll(/`(\/api\/[a-z0-9/_.-]+)`/g)].map((match) => match[1])
    const problems = [
      ...screens.filter((hash) => !mappedScreens.includes(hash)).map((hash) => `screen ${hash} has no notes`),
      ...mappedScreens.filter((hash) => !screens.includes(hash)).map((hash) => `notes for ${hash}, which route.ts no longer has`),
      ...apis.filter((path) => !mappedApis.includes(path)).map((path) => `API ${path} is not listed`),
      ...mappedApis.filter((path) => !apis.includes(path)).map((path) => `listed API ${path} is not in money/server.py`),
    ]
    if (problems.length) die(`docs/feature-map.md is out of date:\n  ${problems.join("\n  ")}`, { problems })
    out({ ok: true, screens: screens.length, apis: apis.length })
  },

  async health() {
    const sha = flag("--sha")
    const state = await requireServer()
    const expected = typeof sha === "string" ? sha : head()
    const matches = state.sha.startsWith(expected) || expected.startsWith(state.sha)
    out({ ok: matches, origin: state.origin, running: state.sha, expected })
    if (!matches) die("the dev server runs a different commit; restart it with `dev --fresh`")
  },
}

if (!command || command === "help" || !commands[command]) {
  console.log(help)
  process.exit(command && command !== "help" ? 1 : 0)
}
await commands[command]()
