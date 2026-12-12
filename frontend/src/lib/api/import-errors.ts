// Only application-owned messages may cross the error boundary. Never echo source.
const messages = new Set([
  "Import must be UTF-8 CSV/TSV, at most 2 MB.",
  "Enter an account name (up to 100 characters).",
  "Invalid mapping.",
  "Invalid column mapping or sign convention.",
  "Institution must be an explicit identifier up to 100 characters.",
  "Select a supported date format.",
  "Map date, description and amount to different columns.",
  "Map details to its own column, different from date, description and amount.",
  "Duplicate column names; use unique headers.",
  "Limit is 10,000 rows per file.",
  "File matches both CSV and TSV. Use an unambiguous export.",
  "No transaction rows found.",
  "Provide a preview token.",
  "Preview expired. Preview the file again.",
  "Select valid, distinct rows.",
  "This file was already imported for this account.",
  "This account changed since preview. Preview the file again to review duplicates.",
])

export function safeImportError(value: unknown): string | null {
  if (typeof value !== "string") return null
  if (messages.has(value)) return value
  if (!/[\r\n]/.test(value) && /^Row [1-9][0-9]{0,6}: (?:malformed CSV\/TSV field|wrong number of fields|invalid date or amount|description is empty or too long|details are too long)\.$/.test(value)) return value
  if (value.startsWith("Column names must match the file. Available: ")) {
    return "Column names must match the file. Enter the exact date, description and amount header names."
  }
  return null
}
