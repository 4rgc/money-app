#!/usr/bin/env node
// Validates docs/adr records and every ADR link in tracked OpenSpec changes and docs/primitives.md.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const adrDir = join(root, "docs/adr")
const errors = []
const fail = (file, message) => errors.push(`${relative(root, file)}: ${message}`)

const records = readdirSync(adrDir).filter((name) => /^\d{4}-[a-z0-9-]+\.md$/.test(name))
const numbers = new Map()
for (const name of records) {
  const file = join(adrDir, name)
  const text = readFileSync(file, "utf8")
  const number = name.slice(0, 4)
  if (numbers.has(number)) fail(file, `number ${number} is also used by ${numbers.get(number)}`)
  numbers.set(number, name)
  if (!text.startsWith(`# ${number}: `)) fail(file, `title must start with "# ${number}: "`)
  if (!/^Status: (accepted|superseded by \d{4})$/m.test(text)) fail(file, "needs 'Status: accepted' or 'Status: superseded by NNNN'")
  if (!/^Date: \d{4}-\d{2}-\d{2}$/m.test(text)) fail(file, "needs 'Date: YYYY-MM-DD'")
  for (const heading of ["## Decision", "## Why", "## Revisit if"]) {
    if (!text.includes(`\n${heading}\n`)) fail(file, `missing '${heading}'`)
  }
}
const index = readFileSync(join(adrDir, "README.md"), "utf8")
for (const name of records) {
  if (!index.includes(`](${name})`)) fail(join(adrDir, "README.md"), `index does not link ${name}`)
}

// Untracked changes are someone's work in progress, so only tracked files are checked.
const tracked = execFileSync("git", ["ls-files", "openspec/changes", "docs/primitives.md"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((path) => path && !path.includes("/archive/") && /(^|\/)(design|proposal|primitives)\.md$/.test(path))

const adrLink = /\]\(([^)\s#]*docs\/adr\/[^)\s#]+)(#[^)]*)?\)|\]\((\d{4}-[a-z0-9-]+\.md)\)/g
for (const path of tracked) {
  const file = join(root, path)
  const text = readFileSync(file, "utf8")
  const targets = [...text.matchAll(adrLink)].map((match) => match[1] ?? `../../../docs/adr/${match[3]}`)
  for (const target of targets) {
    if (!existsSync(resolve(dirname(file), target))) fail(file, `broken ADR link ${target}`)
  }
  if (path.endsWith("design.md") && targets.length === 0) {
    fail(file, "references no ADR; architecture decisions belong in docs/adr/ (see openspec/config.yaml rules)")
  }
}

const catalog = join(root, "docs/primitives.md")
if (existsSync(catalog)) {
  for (const [, list] of readFileSync(catalog, "utf8").matchAll(/adrs: \[([^\]]*)\]/g)) {
    for (const number of list.split(",").map((value) => value.trim()).filter(Boolean)) {
      if (!numbers.has(number)) fail(catalog, `adrs lists ${number}, which has no record`)
    }
  }
}

if (errors.length) {
  console.error(errors.join("\n"))
  process.exit(1)
}
console.log(`ADRs ok: ${records.length} records, ${tracked.length} linked documents`)
