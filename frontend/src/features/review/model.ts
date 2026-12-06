import type { CategorizationGroup, Source } from "@/lib/api/categorization"

export type QueueFilter = "all" | "ready" | "exceptions"
export type ReviewEdit = { category: string; kind: string; revision: number; generation: number; categoryExplicit?: boolean }

export function defaultReviewEdit(group: CategorizationGroup): ReviewEdit {
  const kind = group.proposed_kind ?? group.kind ?? ""
  return {
    category: kind === "transfer" ? "Other" : group.proposed_category ?? "",
    kind,
    revision: group.revision,
    generation: 0,
  }
}

export function approvalCategory(kind: string, category: string): string | null {
  if (kind !== "expense" && kind !== "transfer") return null
  return category || (kind === "transfer" ? "Other" : null)
}

export function canChooseBranches(source: Source, kind: string): boolean {
  return source === "samples" || (!!kind && kind !== "unreviewed")
}

export function isReady(source: Source, group: CategorizationGroup): boolean {
  if (source === "samples") return Boolean(group.proposed_category)
  const kind = group.proposed_kind
  if (!kind || kind === "unreviewed") return false
  return !["expense", "transfer"].includes(kind) || Boolean(group.proposed_category)
}

export function needsDecision(source: Source, edit: ReviewEdit): boolean {
  if (source === "samples") return !edit.category
  if (!edit.kind || edit.kind === "unreviewed") return true
  return ["expense", "transfer"].includes(edit.kind) && !edit.category
}

export function kindName(kind: string | null | undefined): string {
  return ({
    expense: "Expense",
    income: "Income",
    transfer: "Transfer",
    paypal_transfer: "PayPal transfer",
    investment: "Investment trade",
    contribution: "Contribution",
    unreviewed: "Unreviewed",
  } as Record<string, string>)[kind ?? ""] ?? "Unreviewed"
}
