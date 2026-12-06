import type { CategorizationGroup } from "@/lib/api/categorization"
import { ScrollRegion } from "@/components/shared/ScrollRegion"

export function Evidence({ group }: { group: CategorizationGroup }) {
  return (
    <section aria-labelledby="review-evidence-heading" className="flex flex-col gap-2">
      <h3 id="review-evidence-heading" className="font-medium">Evidence</h3>
      {group.reason && <p>{humanReason(group.reason)}</p>}
      {group.variants.length > 0 && <ScrollRegion label="Original description evidence" reserve={80}>
        <ul className="flex flex-col gap-2">
        {group.variants.map((variant, index) => <li key={`${variant.description}-${index}`} className="rounded-md border p-2">
          <p className="break-words">{variant.description}</p>
          <p className="text-xs text-muted-foreground">{variant.occurrences} occurrences{variant.location ? ` · ${variant.location}` : ""}</p>
        </li>)}
        </ul>
      </ScrollRegion>}
      {group.merchant_match && <details>
        <summary className="cursor-pointer font-medium">Merchant match evidence</summary>
        <dl className="mt-2 grid gap-2 text-sm">
          <dt>Status</dt><dd>{group.merchant_match.status}</dd>
          <dt>Method</dt><dd>{group.merchant_match.method}</dd>
          <dt>Reason</dt><dd>{group.merchant_match.reason}</dd>
          {group.merchant_match.name && <><dt>Matched merchant</dt><dd>{group.merchant_match.name}</dd></>}
          {group.merchant_match.candidate_core && <><dt>Candidate core</dt><dd>{group.merchant_match.candidate_core}</dd></>}
          {group.merchant_match.match_scope && <><dt>Rule scope</dt><dd>{group.merchant_match.match_scope}</dd></>}
        </dl>
      </details>}
      <details>
        <summary className="cursor-pointer font-medium">Decision provenance</summary>
        <ScrollRegion label="Decision provenance details" reserve={80} className="mt-2 max-w-full">
          <pre className="whitespace-pre-wrap break-words rounded-md border p-2 text-xs">
            {JSON.stringify(group.provenance, null, 2)}
          </pre>
        </ScrollRegion>
      </details>
    </section>
  )
}

function humanReason(reason: string) {
  const normalized = reason.toLowerCase().replaceAll("_", " ")
  if (normalized.includes("low") && normalized.includes("confidence")) {
    return "The model was not confident enough to settle this suggestion."
  }
  if (normalized.includes("conflict")) {
    return "Evidence conflicts, so this suggestion needs your review."
  }
  if (normalized.includes("insufficient")) {
    return "There is not enough evidence for a reliable suggestion."
  }
  return "Review the supporting evidence before confirming this suggestion."
}
