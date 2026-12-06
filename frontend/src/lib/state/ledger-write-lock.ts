let owner: string | null = null
const listeners = new Set<() => void>()
export function subscribeLedgerWrite(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function acquireLedgerWrite(key: string): boolean {
  if (owner !== null) return false
  owner = key
  listeners.forEach(listener => listener())
  return true
}

export function releaseLedgerWrite(key: string): void {
  if (owner === key) {
    owner = null
    listeners.forEach(listener => listener())
  }
}

export function ledgerWriteBusy(): boolean {
  return owner !== null
}
