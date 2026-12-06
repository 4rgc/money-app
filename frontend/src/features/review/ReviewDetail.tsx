import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { canonicalCategories, type CategorizationGroup, type Source } from "@/lib/api/categorization"
import { Evidence } from "./Evidence"
import { ReviewTransactions } from "./ReviewTransactions"
import { canChooseBranches, kindName, needsDecision, type ReviewEdit } from "./model"

type Props = {
  selected: CategorizationGroup | null
  source: Source
  edit: ReviewEdit
  learn: boolean
  branches: boolean
  rememberExact: boolean
  pending: boolean
  purchaseLocked: boolean
  uncertain: boolean
  selectedCount: number
  selectedGroupsAvailable: boolean
  conflicts: string[]
  onEdit(patch: Partial<ReviewEdit>): void
  onLearn(checked: boolean): void
  onBranches(checked: boolean): void
  onRemember(checked: boolean): void
  onRebase(group: CategorizationGroup): void
  onConfirm(group: CategorizationGroup): void
  onConfirmSelected(): void
  onReload(): void
}

export function ReviewDetail(props: Props) {
  const { selected, source, edit } = props
  return <Card className="min-w-0">
    <CardHeader><CardTitle>Selected group</CardTitle></CardHeader>
    <CardContent className="flex min-w-0 flex-col gap-4">
      {!selected ? <p className="text-sm text-muted-foreground">Choose a group from the queue to inspect its evidence.</p> : <>
        <div>
          <h2 tabIndex={-1} className="break-words text-lg font-semibold">{selected.description}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {selected.occurrences} occurrence{selected.occurrences === 1 ? "" : "s"} · {selected.location || "Location not supplied"}{selected.country ? ` · ${selected.country}` : ""}
          </p>
        </div>
        {selected.proposed_category && <p>Category proposal <Badge variant="secondary">{selected.proposed_category}</Badge></p>}
        {source === "ledger" && <ReviewTransactions key={selected.id} group={selected} onReload={props.onReload} blocked={props.pending || props.uncertain} />}
        {source === "ledger" ? <>
          <label className="flex flex-col gap-1 text-sm">
            Transaction type
            <Select value={edit.kind} onValueChange={(value) => props.onEdit({ kind: value ?? "" })}>
              <SelectTrigger aria-label="Transaction type" className="w-full"><SelectValue placeholder="Choose type">{edit.kind ? kindName(edit.kind) : "Choose type"}</SelectValue></SelectTrigger>
              <SelectContent><SelectGroup>
                <SelectItem value="expense">Expense</SelectItem><SelectItem value="income">Income</SelectItem>
                 <SelectItem value="transfer">Transfer</SelectItem><SelectItem value="investment">Investment trade</SelectItem>
                 <SelectItem value="paypal_transfer">PayPal transfer</SelectItem>
                <SelectItem value="contribution">Contribution</SelectItem><SelectItem value="unreviewed">Unreviewed</SelectItem>
              </SelectGroup></SelectContent>
            </Select>
          </label>
          {edit.kind === "transfer" &&
            <p className="text-sm text-muted-foreground">An unmatched Transfer is counted as an expense or expense offset in its category, defaulting to Other. It is not income. A unique match between your accounts is excluded from both.</p>}
          {edit.kind === "paypal_transfer" && <p className="text-sm text-muted-foreground">{selected.reason === "literal_bank_paypal" ? "The retained bank description contains “paypal”. " : ""}This is a type choice, not a spending category or a confirmed match. Confirmation permits exact CAD funding reconciliation; an unmatched bank charge remains provisional spending.</p>}
          {["investment", "contribution"].includes(edit.kind) &&
            <p className="text-sm text-muted-foreground">{kindName(edit.kind)} is excluded from spending. Category reuse does not apply, but confirmed type reuse can still be saved when enabled.</p>}
          {edit.kind === "unreviewed" && <p className="text-sm text-muted-foreground">Choose a resolved transaction type before confirming.</p>}
          {(edit.kind === "expense" || edit.kind === "transfer") && <label className="flex flex-col gap-1 text-sm">
            {edit.kind === "transfer" ? "Expense or offset category" : "Category"}
            <Select value={edit.category} onValueChange={(value) => props.onEdit({ category: value ?? "" })}>
              <SelectTrigger aria-label="Category" className="w-full"><SelectValue placeholder="Choose category" /></SelectTrigger>
              <SelectContent><SelectGroup>{canonicalCategories.map((category) =>
                <SelectItem key={category} value={category}>{category}</SelectItem>)}</SelectGroup></SelectContent>
            </Select>
          </label>}
        </> : <div className="flex flex-col gap-2 text-sm text-muted-foreground">
          <p>Prepared samples are category-only; transaction type and ledger rules cannot be changed here.</p>
          {selected.proposed_kind && <p>Read-only type proposal: {kindName(selected.proposed_kind)}</p>}
        </div>}
        {source === "samples" && <label className="flex flex-col gap-1 text-sm">
          Category judgment
          <Select value={edit.category} onValueChange={(value) => props.onEdit({ category: value ?? "" })}>
            <SelectTrigger aria-label="Category judgment" className="w-full"><SelectValue placeholder="Choose category" /></SelectTrigger>
            <SelectContent><SelectGroup>{canonicalCategories.map((category) =>
              <SelectItem key={category} value={category}>{category}</SelectItem>)}</SelectGroup></SelectContent>
          </Select>
        </label>}
        <Evidence group={selected} />
        {props.conflicts.includes(selected.id) && <Alert role="alert">
          <AlertTitle>Proposal changed elsewhere</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <p>Your draft is preserved. Current proposal: {selected.proposed_category ?? "no category"} / {kindName(selected.proposed_kind)}. Review the evidence above before explicitly rebasing.</p>
            <Button variant="outline" onClick={() => props.onRebase(selected)}>Rebase my choices to revision {selected.revision}</Button>
          </AlertDescription>
        </Alert>}
        {(source === "samples" || (edit.kind !== "unreviewed" && !!edit.kind)) && <>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={props.learn} onCheckedChange={(checked) => props.onLearn(checked === true)} />
            <span>{source === "samples" ? "Learn category judgments for this prepared sample hash" : "Reuse confirmed type and category for matching descriptions"} <span className="block text-xs text-muted-foreground">On by default. Turn off for a one-time decision. {edit.kind !== "expense" && edit.kind !== "transfer" && source === "ledger" ? "Category reuse does not apply to this transaction type. " : ""}Exact-description reuse is the default; branch matching requires separate consent. This is not an accuracy estimate.</span></span>
          </label>
          {props.learn && canChooseBranches(source, edit.kind) && <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={props.branches} onCheckedChange={(checked) => props.onBranches(checked === true)} />
            <span>Also reuse for explicit whole-token merchant branches <span className="block text-xs text-muted-foreground">Off by default. Only broaden matching when the branch names clearly refer to the same merchant.</span></span>
          </label>}
          {source === "ledger" && <details>
            <summary className="cursor-pointer text-sm font-medium">Advanced: remember exact description</summary>
            <label className="mt-2 flex items-start gap-2 text-sm">
              <Checkbox checked={props.rememberExact} onCheckedChange={(checked) => props.onRemember(checked === true)} />
              <span>Remember this exact description for imported transactions only</span>
            </label>
          </details>}
        </>}
        <div className="flex flex-wrap gap-2">
          <Button disabled={props.pending || props.uncertain || props.purchaseLocked || needsDecision(source, edit)}
            onClick={() => props.onConfirm(selected)}>Confirm this group</Button>
          <Button variant="outline" disabled={props.pending || props.uncertain || props.purchaseLocked || props.selectedCount === 0 || !props.selectedGroupsAvailable}
            onClick={props.onConfirmSelected}>Confirm {props.selectedCount} selected</Button>
        </div>
        {props.pending && <p role="status">Saving confirmation… other groups remain available after this request.</p>}
        {props.uncertain && <p role="alert">Confirmation status is unknown. Reload saved state before any further confirmation.</p>}
      </>}
    </CardContent>
  </Card>
}
