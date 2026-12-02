export const paypalHeaders = [
  "Date",
  "Time",
  "TimeZone",
  "Name",
  "Type",
  "Status",
  "Currency",
  "Amount",
  "Fees",
  "Total",
  "Exchange Rate",
  "Receipt ID",
  "Balance",
  "Transaction ID",
  "Item Title",
] as const

export type PayPalCsvRow = Partial<Record<(typeof paypalHeaders)[number], string | number>>

function csvCell(value: string | number | undefined): string {
  const text = String(value ?? "")
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function paypalCsv(rows: readonly PayPalCsvRow[]): string {
  const lines = [
    paypalHeaders.join(","),
    ...rows.map((row) => paypalHeaders.map((header) => csvCell(row[header])).join(",")),
  ]
  return `${lines.join("\r\n")}\r\n`
}
