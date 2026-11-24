import type { CategorizationGroup, Source } from "@/lib/api/categorization"

export type QueueFilter = "all" | "ready" | "exceptions"
export type ReviewEdit = { category: string; kind: string; revision: number; generation: number }

export function isReady(source: Source, group: CategorizationGroup): boolean {
  if (source === "samples") return Boolean(group.proposed_category)
  const kind = group.proposed_kind
  if (!kind || kind === "unreviewed") return false
  return kind !== "expense" || Boolean(group.proposed_category)
}

export function needsDecision(source: Source, edit: ReviewEdit): boolean {
  if (source === "samples") return !edit.category
  if (!edit.kind || edit.kind === "unreviewed") return true
  return edit.kind === "expense" && !edit.category
}

export function kindName(kind: string | null | undefined): string {
  return ({
    expense: "Expense",
    income: "Income",
    transfer: "Transfer",
    investment: "Investment trade",
    contribution: "Contribution",
    unreviewed: "Unreviewed",
  } as Record<string, string>)[kind ?? ""] ?? "Unreviewed"
}
