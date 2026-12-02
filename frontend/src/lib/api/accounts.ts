import { array, ContractError, object, oneOf, positiveId, text } from "./contract.ts"

export type Account = { id: number; name: string; account_type: "regular" | "paypal" }
export function parseAccount(value: unknown): Account {
  const item = object(value)
  const name = text(item.name)
  if (!name.length) throw new ContractError()
  return { id: positiveId(item.id), name,
    account_type: item.account_type === undefined ? "regular" : oneOf(item.account_type, ["regular", "paypal"] as const) }
}
export function operationId(value: unknown): string {
  const id = text(value)
  if (!/^[a-f0-9]{32}$/.test(id)) throw new ContractError()
  return id
}
export function parseAccounts(value: unknown): Account[] {
  const accounts = array(object(value).accounts, parseAccount)
  if (new Set(accounts.map(account => account.id)).size !== accounts.length ||
      new Set(accounts.map(account => account.name)).size !== accounts.length) throw new ContractError()
  return accounts
}
export function parseCreation(value: unknown) {
  const item = object(value)
  const status = oneOf(item.status, ["created", "exists"] as const)
  if (status === "exists" && item.operation_id !== null) throw new ContractError()
  return { status, account: parseAccount(item.account),
    operation_id: status === "created" ? operationId(item.operation_id) : null }
}
export function parseCreationReceipt(value: unknown) {
  const item = object(value)
  return { operation_id: operationId(item.operation_id),
    account: item.account === null ? null : parseAccount(item.account) }
}
