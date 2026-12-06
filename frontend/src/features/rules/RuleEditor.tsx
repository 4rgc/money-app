import { Button } from "@/components/ui/button"
import { canonicalCategories, type CategorizationRule } from "@/lib/api/categorization"
import { operationCompatible, operationDescription, type Draft } from "./model"
import { RuleSelect } from "./RuleSelect"
import type { RulesSession } from "./session-store"

export function RuleEditor({ rule, draft, session, locked, stale, previewing }: {
  rule: CategorizationRule
  draft: Draft
  session: RulesSession
  locked: boolean
  stale: boolean
  previewing: boolean
}) {
  const operation = draft.operation
  const conflict = draft.conflict || draft.revision !== rule.revision
  const compatible = operationCompatible(operation, rule)
  return (
    <section aria-label="Edit rule" className="space-y-4 rounded-lg border bg-muted/30 p-4">
      <h3 className="font-semibold">Proposed change</h3>
      <p className="wrap-anywhere text-sm">{operationDescription(operation, rule)}</p>
      {!compatible && <p role="alert" className="text-sm">
        This description is missing or already excluded in the saved rule. The draft is retained but is incompatible. Cancel it or choose a different active description; it cannot be rebased or reviewed.
      </p>}
      {operation.action === "update_category" && (
        <RuleSelect label="New category" value={operation.category} disabled={locked}
          options={canonicalCategories.map(value => ({ value, label: value }))}
          onChange={category => session.edit({ action: "update_category", category })} />
      )}
      {operation.action === "update_scope" && (
        <RuleSelect label="Reuse scope" value={operation.match_scope} disabled={locked}
          options={[
            { value: "exact", label: "Exact matching" },
            { value: "branches", label: "Explicit whole-token branches" },
          ]}
          onChange={value => session.edit({ action: "update_scope", match_scope: value === "branches" ? "branches" : "exact" })} />
      )}
      {operation.action === "update_scope" && <p className="text-sm text-muted-foreground">
        Branch reuse requires a complete distinctive merchant anchor and an explicit whole-token branch. Similar-looking names alone do not qualify.
      </p>}
      {conflict && (
        <div className="space-y-2 text-sm" role="alert">
          <p>Your draft is based on an older or rejected revision. Reload rules, compare the saved category and scope above, then explicitly retain this draft against the loaded revision.</p>
          <Button variant="outline" disabled={locked || stale || !compatible} onClick={session.rebase} className="h-auto whitespace-normal">
            Review draft against saved revision
          </Button>
        </div>
      )}
      {draft.preview && !conflict && !stale && compatible ? (
        <section aria-labelledby="rule-impact-heading" className="space-y-3 border-t pt-4">
          <h3 id="rule-impact-heading" className="font-semibold">Review change</h3>
          <p className="text-sm">The server preview identifies:</p>
          <ul className="list-inside list-disc space-y-2 text-sm tabular-nums">
            <li>{draft.preview.affected_pending} pending records affected.</li>
            <li>{draft.preview.affected_automatic} automatically derived records affected.</li>
            <li>{draft.preview.protected_manual} explicit manual decisions protected.</li>
          </ul>
          <p className="text-sm text-muted-foreground">
            These are affected transaction or sample-evidence records, not review groups. Pausing or removing a description may return derived records to review; it does not promise immediate categorization of every affected pending record.
          </p>
          <Button disabled={locked} onClick={() => void session.apply()}>Apply change</Button>
        </section>
      ) : (
        <Button disabled={locked || stale || !!conflict || !compatible || previewing} onClick={() => void session.review()}>
          {previewing ? "Reviewing change…" : "Review change"}
        </Button>
      )}
      <Button className="ms-2" variant="outline" disabled={locked} onClick={() => session.edit(null)}>Cancel change</Button>
    </section>
  )
}
