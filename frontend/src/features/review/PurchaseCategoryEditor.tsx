import { useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import { canonicalCategories, type CategorizationGroup } from "@/lib/api/categorization"
import type { ReviewTransaction } from "@/lib/api/review-transactions"
import { kindName } from "./model"
import { useReviewSession } from "./session"

export function PurchaseCategoryEditor({ row, group, blocked }: {
  row: ReviewTransaction; group: CategorizationGroup; blocked: boolean
}) {
  const { purchases } = useReviewSession()
  const state = useSyncExternalStore(purchases.subscribe, purchases.getSnapshot)
  const draft = state.drafts[row.id]
  const ownPending = state.operation?.request.transaction_id === row.id
  const value = draft?.category ?? (canonicalCategories.some(value => value === row.category) ? row.category : "")
  return <div className="space-y-2 border-t pt-3">
    <label htmlFor={`purchase-category-${row.id}`} className="block text-sm font-medium">Category for this transaction</label>
    <select id={`purchase-category-${row.id}`} aria-label={`Category for transaction ${row.id}`}
      className="min-h-11 w-full min-w-0 rounded-md border border-foreground/60 bg-background px-3 text-foreground outline-offset-2 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring active:translate-y-px active:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
      value={value} disabled={blocked || !!ownPending}
      onChange={event => purchases.edit(row, group.id, group.revision, event.target.value)}>
      <option value="" disabled>Choose category</option>
      {canonicalCategories.map(category => <option key={category} value={category}>{category}</option>)}
    </select>
    <p className="text-xs text-muted-foreground">
      {kindName(row.kind)}. Saves only this transaction; no rule is learned.
      {row.kind !== "expense" && " Saving a category does not change its type or make it spending."}
    </p>
    <div className="flex flex-wrap gap-2">
      <Button className="min-h-11 whitespace-normal border-foreground/60 dark:border-foreground/60" variant="outline"
        disabled={blocked || !!state.operation || !draft}
        onClick={() => void purchases.save(row, group.id, group.revision)}>Save category</Button>
      {draft && <Button className="min-h-11 whitespace-normal" variant="ghost" disabled={!!ownPending}
        onClick={() => purchases.discard(row.id)}>Discard category choice</Button>}
    </div>
  </div>
}
