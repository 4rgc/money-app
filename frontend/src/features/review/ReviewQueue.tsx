import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { ScrollRegion } from "@/components/shared/ScrollRegion"
import { canonicalCategories, type CategorizationGroup, type Source } from "@/lib/api/categorization"
import { isReady, needsDecision, type QueueFilter, type ReviewEdit } from "./model"

const PAGE_SIZE = 20

type Props = {
  groups: CategorizationGroup[]
  total: number
  counts: { proposed: number; exceptions: number }
  loading: boolean
  source: Source
  filter: QueueFilter
  offset: number
  selectedId: string
  selection: Record<string, { revision: number; generation: number }>
  selectedCount: number
  pending: boolean
  uncertain: boolean
  stale: boolean
  getEdit(group: CategorizationGroup): ReviewEdit
  selectable(group: CategorizationGroup): boolean
  onFilter(filter: QueueFilter): void
  onOffset(offset: number): void
  onSelectPage(checked: boolean): void
  onToggle(group: CategorizationGroup, checked: boolean): void
  onChoose(group: CategorizationGroup): void
  onEdit(group: CategorizationGroup, patch: Partial<ReviewEdit>): void
  onConfirm(group: CategorizationGroup): void
}

export function ReviewQueue(props: Props) {
  const rows = props.groups
  const eligible = rows.filter(props.selectable)
  const pageSelectionCount = rows.filter((group) => props.selection[group.id]).length
  return <Card className="min-w-0">
    <CardHeader className="pb-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><CardTitle><h2 id="review-queue-heading" tabIndex={-1}
          className="rounded-sm focus-visible:outline-2 focus-visible:outline-ring">Review queue</h2></CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">Review groups: {props.counts.proposed} ready · {props.counts.exceptions} need a decision</p>
        </div>
        <ToggleGroup multiple={false} value={[props.filter]} aria-label="Queue filter" variant="outline" size="sm"
          onValueChange={(values) => {
            const value = values[0]
            if (value === "all" || value === "ready" || value === "exceptions") props.onFilter(value)
          }}>
          <ToggleGroupItem value="all">All</ToggleGroupItem>
          <ToggleGroupItem value="ready">Ready</ToggleGroupItem>
          <ToggleGroupItem value="exceptions">Needs decision</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox aria-label="Select ready suggestions on this page"
            checked={eligible.length > 0 && pageSelectionCount === eligible.length}
            onCheckedChange={(checked) => props.onSelectPage(checked === true)} />
          Select ready suggestions on this page
        </label>
        <span className="text-xs text-muted-foreground">{props.selectedCount}/100 selected across pages</span>
      </div>
    </CardHeader>
    <CardContent className="flex min-w-0 flex-col gap-2">
      {props.stale && rows.length > 0 && <p role="status" className="text-xs text-muted-foreground">
        Showing the last successfully loaded queue while the selected source or filter refreshes.
      </p>}
      <ScrollRegion label="Review groups" reserve={80} className="flex min-w-0 flex-col gap-2">
        {props.loading && rows.length === 0 && <p role="status">Loading review groups…</p>}
        {!props.loading && rows.length === 0 && <p className="rounded-md border p-4 text-sm text-muted-foreground">
          {props.total === 0
            ? props.filter === "all" ? "No pending groups. Run local categorization to create proposals."
              : `No ${props.filter === "ready" ? "ready" : "exception"} groups in this queue.`
            : "No groups on this page."}
        </p>}
        {rows.map((group) => {
          const ready = isReady(props.source, group)
          const edit = props.getEdit(group)
          return <div key={group.id} className={`min-w-0 rounded-md border p-2 ${props.selectedId === group.id ? "bg-accent/50" : ""}`}>
            <div className="flex min-w-0 items-start gap-2">
              <Checkbox aria-label={`Select ${group.description}`} checked={Boolean(props.selection[group.id])}
                disabled={!props.selectable(group) || props.uncertain || props.pending}
                onCheckedChange={(checked) => props.onToggle(group, checked === true)} />
              <button type="button" className="min-w-0 flex-1 rounded-sm text-left"
                id={`review-group-${group.id}`}
                aria-current={props.selectedId === group.id ? "true" : undefined} onClick={() => props.onChoose(group)}>
                <span className="block break-words font-medium">{group.description}</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {group.occurrences} occurrence{group.occurrences === 1 ? "" : "s"} · {group.location || "Location not supplied"}
                </span>
                <span className="mt-1 flex flex-wrap gap-1">
                  {group.proposed_category && <Badge variant="secondary">Proposed · {group.proposed_category}</Badge>}
                  <Badge variant={ready ? "outline" : "destructive"}>{ready ? "Ready" : "Needs decision"}</Badge>
                </span>
              </button>
            </div>
            {ready && <div className="mt-2 flex justify-end">
              <Button size="sm" variant="outline" disabled={props.pending || props.uncertain || needsDecision(props.source, edit)}
                onClick={() => props.onConfirm(group)}>Confirm this group</Button>
            </div>}
            {!ready && <p className="mt-2 text-xs text-muted-foreground">
              Resolve the required type or category in the detail panel before this group can be selected.
            </p>}
            {!ready && props.source === "ledger" && <div className="mt-2 flex flex-wrap gap-2">
              <Select value={edit.kind} onValueChange={(value) => props.onEdit(group, { kind: value ?? "" })}>
                <SelectTrigger aria-label={`Transaction type for ${group.description}`}><SelectValue placeholder="Choose type" /></SelectTrigger>
                <SelectContent><SelectGroup>
                  <SelectItem value="expense">Expense</SelectItem><SelectItem value="income">Income</SelectItem>
                  <SelectItem value="transfer">Transfer</SelectItem><SelectItem value="investment">Investment trade</SelectItem>
                  <SelectItem value="contribution">Contribution</SelectItem><SelectItem value="unreviewed">Unreviewed</SelectItem>
                </SelectGroup></SelectContent>
              </Select>
              {edit.kind === "expense" && <Select value={edit.category} onValueChange={(value) => props.onEdit(group, { category: value ?? "" })}>
                <SelectTrigger aria-label={`Category for ${group.description}`}><SelectValue placeholder="Choose category" /></SelectTrigger>
                <SelectContent><SelectGroup>{canonicalCategories.map((category) =>
                  <SelectItem key={category} value={category}>{category}</SelectItem>)}</SelectGroup></SelectContent>
              </Select>}
            </div>}
          </div>
        })}
      </ScrollRegion>
      <div className="flex items-center justify-between gap-2 border-t pt-3">
        <Button variant="outline" size="sm" disabled={props.offset === 0 || props.loading}
          onClick={() => props.onOffset(Math.max(0, props.offset - PAGE_SIZE))}>Previous</Button>
        <span aria-live="polite" className="text-xs text-muted-foreground">
          {props.total ? `${Math.min(props.offset + 1, props.total)}–${Math.min(props.offset + PAGE_SIZE, props.total)} of ${props.total}` : "0 groups"}
        </span>
        <Button variant="outline" size="sm" disabled={props.offset + PAGE_SIZE >= props.total || props.loading}
          onClick={() => props.onOffset(props.offset + PAGE_SIZE)}>Next</Button>
      </div>
    </CardContent>
  </Card>
}
