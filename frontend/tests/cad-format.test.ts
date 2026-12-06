import assert from "node:assert/strict"
import { test } from "node:test"
import { formatCadCents, parseCadCents } from "../src/lib/money/cad.ts"

// Independent oracle: group decimal digits directly, without Intl format parts
// or converting cents to floating-point dollars.
function expectedCad(cents: bigint): string {
  const magnitude = (cents < 0n ? -cents : cents).toString().padStart(3, "0")
  const dollars = magnitude.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  return `${cents < 0n ? "-" : ""}$${dollars}.${magnitude.slice(-2)}`
}

test("CAD fractions follow all grouped dollar digits for either sign", () => {
  assert.equal(formatCadCents(123456), "$1,234.56")
  assert.equal(formatCadCents(-123456), "-$1,234.56")
})

test("CAD formatting preserves multiple groups through both safe integer cent bounds", () => {
  const magnitudes = [
    100000n,
    123456789n,
    123456789012n,
    9007199254740990n,
    9007199254740991n,
  ]
  assert.equal(expectedCad(9007199254740991n), "$90,071,992,547,409.91")
  for (const magnitude of magnitudes) {
    for (const cents of [magnitude, -magnitude]) {
      assert.equal(formatCadCents(Number(cents)), expectedCad(cents), `cents: ${cents}`)
    }
  }
})

test("CAD formatting retains zero and signed subdollar cents", () => {
  for (const [cents, expected] of [
    [0, "$0.00"],
    [-0, "$0.00"],
    [1, "$0.01"],
    [-1, "-$0.01"],
    [10, "$0.10"],
    [-10, "-$0.10"],
    [99, "$0.99"],
    [-99, "-$0.99"],
    [100, "$1.00"],
    [-100, "-$1.00"],
  ] as const) {
    assert.equal(formatCadCents(cents), expected)
  }
})

test("formatted CAD roundtrips through the plain decimal parser without losing sign or magnitude", () => {
  for (const magnitude of [0n, 1n, 99n, 100n, 123456n, 123456789012n, 9007199254740991n]) {
    for (const cents of [magnitude, -magnitude]) {
      const formatted = formatCadCents(Number(cents))
      assert.equal(formatted, expectedCad(cents))
      // The parser intentionally accepts plain decimals, not currency/group marks.
      const plainDecimal = formatted.replace("$", "").replaceAll(",", "")
      assert.equal(parseCadCents(plainDecimal), Number(cents))
      const positiveDecimal = plainDecimal.replace(/^-/, "")
      assert.equal(parseCadCents(`+${positiveDecimal}`), Number(magnitude))
    }
  }
})

test("CAD helpers reject unsafe integer cents and out-of-range decimal magnitudes", () => {
  for (const value of [NaN, Infinity, -Infinity, 0.5, 9007199254740992, -9007199254740992]) {
    assert.throws(() => formatCadCents(value), /safe integer/)
  }
  assert.equal(parseCadCents("90071992547409.92"), null)
  assert.equal(parseCadCents("-90071992547409.92"), null)
})
