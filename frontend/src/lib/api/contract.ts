export class ContractError extends Error {
  constructor() {
    super("The local service returned data in an unexpected format.")
    this.name = "ContractError"
  }
}

export function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ContractError()
  }
  return value as Record<string, unknown>
}

export function text(value: unknown): string {
  if (typeof value !== "string") throw new ContractError()
  return value
}

export function optionalText(value: unknown): string | null {
  return value === null ? null : text(value)
}

export function bool(value: unknown): boolean {
  if (typeof value !== "boolean") throw new ContractError()
  return value
}

export function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new ContractError()
  }
  return value
}

export function finiteNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new ContractError()
  return value
}

export function positiveId(value: unknown): number {
  const result = integer(value)
  if (result < 1) throw new ContractError()
  return result
}

export function stringId(value: unknown): string {
  const result = text(value)
  if (!result || result.length > 256) throw new ContractError()
  return result
}

export function oneOf<const T extends readonly string[]>(
  value: unknown,
  values: T
): T[number] {
  if (typeof value !== "string" || !values.includes(value)) {
    throw new ContractError()
  }
  return value
}

export function array<T>(value: unknown, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new ContractError()
  return value.map(parse)
}

export function record<T>(
  value: unknown,
  parse: (item: unknown) => T
): Record<string, T> {
  const source = object(value)
  return Object.fromEntries(
    Object.entries(source).map(([key, item]) => [key, parse(item)])
  )
}

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

export function jsonValue(value: unknown, depth = 0): JsonValue {
  if (depth > 8) throw new ContractError()
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return value
  if (typeof value === "number") return finiteNumber(value)
  if (Array.isArray(value)) {
    if (value.length > 500) throw new ContractError()
    return value.map((item) => jsonValue(item, depth + 1))
  }
  const source = object(value)
  const entries = Object.entries(source)
  if (entries.length > 500) throw new ContractError()
  return Object.fromEntries(
    entries.map(([key, item]) => [key, jsonValue(item, depth + 1)])
  )
}

export function jsonObject(value: unknown): Record<string, JsonValue> {
  const parsed = jsonValue(value)
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ContractError()
  }
  return parsed
}

export function nullable<T>(
  value: unknown,
  parse: (item: unknown) => T
): T | null {
  return value === null ? null : parse(value)
}

export function optional<T>(
  source: Record<string, unknown>,
  key: string,
  parse: (value: unknown) => T
): T | undefined {
  return key in source ? parse(source[key]) : undefined
}

export function enumValue<const T extends readonly string[]>(
  value: unknown,
  values: T
): T[number] {
  return oneOf(value, values)
}
