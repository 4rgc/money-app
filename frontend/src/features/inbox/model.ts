import type { InboxQuestion } from "@/lib/api/inbox"

/** Server order is the impact order; Later moves a question behind the rest without reordering the others. */
export function arrange(questions: readonly InboxQuestion[], later: ReadonlySet<string>) {
  return [...questions.filter(q => !later.has(q.id)), ...questions.filter(q => later.has(q.id))]
}

/** A question is New when an earlier visit had no such question; the first visit marks nothing. */
export function newIds(questions: readonly InboxQuestion[], known: ReadonlySet<string> | null) {
  return new Set(known === null ? [] : questions.map(q => q.id).filter(id => !known.has(id)))
}

export function impactText(count: number, cents: number, format: (cents: number) => string) {
  return `Settles ${count} transaction${count === 1 ? "" : "s"}, ${format(cents)}`
}
