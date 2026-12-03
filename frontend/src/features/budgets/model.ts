import { parseCadCents } from "../../lib/money/cad.ts"
import { budgetCategories, type Budget, type BudgetPayload } from "../../lib/api/planning.ts"

export type BudgetDraft = { income: string; targets: Record<string, string>; generation: number
  expectedRevision: number; copyFrom?: { month: string; revision: number } }
function decimal(cents: number | null) {
  if (cents === null) return ""
  const amount = BigInt(cents)
  return `${amount / 100n}.${(amount % 100n).toString().padStart(2, "0")}`
}
export function draftFromBudget(budget: Budget): BudgetDraft {
  return { income: decimal(budget.planned_income_cents),
    targets: Object.fromEntries(budgetCategories.map(category => [category,
      category in budget.category_targets ? decimal(budget.category_targets[category]) : ""])),
    generation: 0, expectedRevision: budget.revision }
}
export function budgetPayload(selected: string, draft: BudgetDraft, identifier: string): BudgetPayload | null {
  const income = draft.income.trim() ? parseCadCents(draft.income) : null
  if (draft.income.trim() && (income === null || income < 0)) return null
  const targets: Record<string, number> = {}
  for (const category of budgetCategories) {
    const input = draft.targets[category] ?? ""
    if (!input.trim()) continue
    const cents = parseCadCents(input)
    if (cents === null || cents < 0) return null
    targets[category] = cents
  }
  if (Object.values(targets).reduce((sum, cents) => sum + BigInt(cents), 0n) > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return { month: selected, expected_revision: draft.expectedRevision, operation_id: identifier,
    planned_income_cents: income, category_targets: targets,
    ...(draft.copyFrom ? { copy_from: draft.copyFrom } : {}) }
}
