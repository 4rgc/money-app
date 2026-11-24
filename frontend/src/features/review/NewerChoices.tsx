import { Button } from "@/components/ui/button"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import type { Source } from "@/lib/api/categorization"
import type { ReviewEdit } from "./model"
import { kindName } from "./model"
import type { NewerChoice } from "./session"

type Props = {
  source: Source
  choices: Record<string, NewerChoice>
  drafts: Record<string, ReviewEdit>
  onDiscard(id: string): void
}

export function NewerChoices({ source, choices, drafts, onDiscard }: Props) {
  const entries = Object.entries(choices).filter(([id]) => drafts[id])
  if (!entries.length) return null
  return (
    <section aria-labelledby="newer-choices-heading" className="flex min-w-0 flex-col gap-3">
      <h2 id="newer-choices-heading" className="font-semibold" tabIndex={-1}>Newer unsaved choices</h2>
      <p className="text-sm text-muted-foreground">
        These groups have already been reviewed. Your later edits are kept below for comparison, not applied automatically.
      </p>
      <ScrollRegion label="Newer unsaved choice rows" reserve={80} className="flex min-w-0 flex-col gap-3">
      {entries.map(([id, choice]) => {
        const draft = drafts[id]
        const categoryApplies = source === "samples" || draft.kind === "expense"
        return (
          <Card key={id} size="sm">
            <CardHeader>
              <CardTitle>{choice.submitted.description}</CardTitle>
              <CardDescription>
                {choice.outcome === "saved"
                  ? "The earlier confirmation saved; your later choices are still unsaved."
                  : "The group is now reviewed. Check its saved values before making another change."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid min-w-0 gap-2 text-sm sm:grid-cols-2">
                <div><dt className="text-muted-foreground">Earlier submitted choice</dt>
                  <dd className="break-words">{choice.submitted.category || kindName(choice.submitted.kind)}</dd></div>
                <div><dt className="text-muted-foreground">Your later choice (unsaved)</dt>
                  <dd className="break-words">{categoryApplies ? draft.category : kindName(draft.kind)}</dd></div>
              </dl>
            </CardContent>
            <CardFooter className="flex flex-wrap gap-3">
              {source === "ledger" && <a href="#transactions" className="underline underline-offset-4">View transactions</a>}
              <Button variant="outline" size="sm" onClick={() => onDiscard(id)}
                aria-label={`Discard newer draft for ${choice.submitted.description}`}>Discard this draft</Button>
            </CardFooter>
          </Card>
        )
      })}
      </ScrollRegion>
    </section>
  )
}
