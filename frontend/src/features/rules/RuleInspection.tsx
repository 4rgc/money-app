import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import type { CategorizationRule } from "@/lib/api/categorization"
import type { Draft } from "./model"
import { RuleEditor } from "./RuleEditor"
import type { RulesSession } from "./session-store"
import { RuleLifecyclePanel } from "./RuleLifecyclePanel"

export function RuleInspection({ rule, draft, session, locked, stale, previewing }: {
  rule: CategorizationRule
  draft?: Draft
  session: RulesSession
  locked: boolean
  stale: boolean
  previewing: boolean
}) {
  return (
    <section aria-label="Rule details" className="min-w-0 space-y-6 rounded-lg border bg-card p-4 text-card-foreground sm:p-6">
      <header className="space-y-2">
        <h2 className="wrap-anywhere text-lg font-semibold">{rule.core}</h2>
        <Badge variant="secondary">{rule.active ? "Active rule" : "Paused rule"}</Badge>
      </header>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><p className="text-sm text-muted-foreground">Saved category</p><p className="font-medium">{rule.category}</p></div>
          <Button variant="outline" disabled={locked || stale} onClick={() => session.edit({ action: "update_category", category: rule.category })}>Change category</Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0"><p className="text-sm text-muted-foreground">Saved reuse scope</p><p className="font-medium">{rule.match_scope === "branches" ? "Explicit whole-token branches" : "Exact matching"}</p></div>
          <Button variant="outline" disabled={locked || stale} onClick={() => session.edit({ action: "update_scope", match_scope: rule.match_scope })}>Change reuse scope</Button>
        </div>
        <Button variant="outline" disabled={locked || stale || !rule.active} onClick={() => session.edit({ action: "disable" })}>Pause rule</Button>
      </div>
      {draft && <RuleEditor rule={rule} draft={draft} session={session} locked={locked} stale={stale} previewing={previewing} />}
      <section className="space-y-3" aria-label="Rule descriptions">
        <h3 className="font-semibold">Descriptions and aliases</h3>
        <p className="text-sm text-muted-foreground">Saved description evidence is shown in full. Removing a description excludes it from this rule; original imported records are unchanged.</p>
        {!rule.aliases.length && <p className="text-sm">No saved aliases.</p>}
        <ScrollRegion label="Saved descriptions and aliases" reserve={32}>
          <ul className="space-y-3">
          {rule.aliases.map(alias => <li key={alias.id} className="min-w-0 space-y-2 border-b pb-3 last:border-0">
            <p className="wrap-anywhere text-sm">{alias.description}</p>
            <p className="wrap-anywhere text-xs text-muted-foreground">Normalized evidence: {alias.core}</p>
            {alias.active ? <Button variant="outline" size="sm" disabled={locked || stale}
              aria-label={`Remove description ${alias.description}`}
              onClick={() => session.edit({ action: "exclude_alias", alias_id: alias.id })}>Remove from this rule</Button>
              : <Badge variant="secondary">Excluded description</Badge>}
          </li>)}
          </ul>
        </ScrollRegion>
      </section>
      <details className="min-w-0 space-y-3 text-sm">
        <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Technical evidence and revision</summary>
        <dl className="grid min-w-0 gap-2 wrap-anywhere text-muted-foreground">
          <div><dt>Rule revision</dt><dd>{rule.revision}</dd></div>
          <div><dt>Matching version</dt><dd>{rule.matching_version}</dd></div>
          <div><dt>Account scope</dt><dd>{rule.account_scope || "Any account"}</dd></div>
          <div><dt>Institution scope</dt><dd>{rule.institution_scope || "Any institution"}</dd></div>
          <div><dt>Country evidence</dt><dd>{rule.country_scope || "Not specified"}</dd></div>
          <div><dt>Direction / type scope</dt><dd>{rule.direction_scope || "Not specified"} / {rule.source_type_scope || "Not specified"}</dd></div>
        </dl>
        <p className="text-muted-foreground">Local-place evidence is optional and is not a category source. Missing model or merchant index does not block saved-rule inspection. No model or index lookup is requested here.</p>
      </details>
      <RuleLifecyclePanel kind="category" source={rule.source} fingerprint={rule.source_hash || undefined}
        id={rule.id} revision={rule.revision} name={rule.core} stale={stale} />
    </section>
  )
}
