import type { InboxQuestion } from "@/lib/api/inbox"

/** Server order is the impact order; Later moves a question behind the rest without reordering the others. */
export function arrange(questions: readonly InboxQuestion[], later: ReadonlySet<string>) {
  return [...questions.filter(q => !later.has(q.id)), ...questions.filter(q => later.has(q.id))]
}

/** A question is New when an earlier visit had no such question; the first visit marks nothing. */
export function newIds(questions: readonly InboxQuestion[], known: ReadonlySet<string> | null) {
  return new Set(known === null ? [] : questions.map(q => q.id).filter(id => !known.has(id)))
}

export function impactText(q: InboxQuestion, format: (cents: number) => string) {
  if (q.kind === "unreadable") return `Keeps ${q.settles_count} PayPal row${q.settles_count === 1 ? "" : "s"} out of your totals`
  return `Settles ${q.settles_count} transaction${q.settles_count === 1 ? "" : "s"}, ${format(q.settles_cents)}`
}
