export class RemovedControlFocus<T> {
  private pending: { origin: T; destination: "account" | "name" } | null = null
  begin(origin: T, destination: "account" | "name") { this.pending = { origin, destination } }
  cancel() { this.pending = null }
  interaction(target: T) {
    if (this.pending && target !== this.pending.origin) this.cancel()
  }
  take(active: T | null, connected: (origin: T) => boolean) {
    const pending = this.pending
    if (!pending || connected(pending.origin)) return null
    return this.takeSettled(active)
  }
  takeSettled(active: T | null) {
    const pending = this.pending
    if (!pending) return null
    this.cancel()
    return active === null || active === pending.origin ? pending.destination : null
  }
}
