const wholeFormatter = new Intl.NumberFormat("en-CA", {
  style: "currency",
  currency: "CAD",
  maximumFractionDigits: 0,
})
const decimalMark =
  new Intl.NumberFormat("en-CA")
    .formatToParts(1.1)
    .find((part) => part.type === "decimal")?.value ?? "."

export function formatCadCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new Error("CAD cents must be a safe integer.")
  }
  const amount = BigInt(cents)
  const negative = amount < 0n
  const absolute = negative ? -amount : amount
  const whole = absolute / 100n
  const fraction = (absolute % 100n).toString().padStart(2, "0")
  const parts = wholeFormatter.formatToParts(negative ? -whole : whole)
  if (negative && whole === 0n) {
    const negativeParts = wholeFormatter.formatToParts(-1n)
    const sign =
      negativeParts.find((part) => part.type === "minusSign")?.value ?? "-"
    const currency =
      parts.find((part) => part.type === "currency")?.value ?? "CA$"
    const currencyIndex = parts.findIndex((part) => part.type === "currency")
    if (
      currencyIndex >= 0 &&
      currencyIndex < parts.findIndex((part) => part.type === "integer")
    ) {
      return `${sign}${currency}0${decimalMark}${fraction}`
    }
    return `${sign}0${decimalMark}${fraction}\u00a0${currency}`
  }
  const lastIntegerIndex = parts.findLastIndex((part) => part.type === "integer")
  const output = parts.map((part, index) => {
    if (index === lastIntegerIndex) {
      return `${part.value}${decimalMark}${fraction}`
    }
    return part.value
  })
  return output.join("")
}

export function parseCadCents(input: string): number | null {
  const value = input.trim()
  const match = /^([+-]?)(?:([0-9]+)(?:\.([0-9]{1,2}))?|\.([0-9]{1,2}))$/.exec(
    value
  )
  if (!match) return null
  const dollars = BigInt(match[2] || "0")
  const fraction = (match[3] ?? match[4] ?? "").padEnd(2, "0")
  const cents = dollars * 100n + BigInt(fraction || "0")
  const signed = match[1] === "-" ? -cents : cents
  if (
    signed > BigInt(Number.MAX_SAFE_INTEGER) ||
    signed < BigInt(Number.MIN_SAFE_INTEGER)
  ) {
    return null
  }
  return Number(signed)
}
