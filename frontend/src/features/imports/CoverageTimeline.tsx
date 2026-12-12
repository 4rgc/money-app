import type { AccountTimeline } from "../../lib/api/ledger.ts"
import { timelinePieces, type Piece } from "./timeline-pieces.ts"

const day = (value: string) => Date.parse(`${value}T00:00:00Z`) / 86_400_000

const label = { covered: "Covered", inferred: "Covered (inferred)", hole: "Hole: no import covers these days" }
const tone = {
  covered: "bg-primary",
  inferred: "border border-dashed border-primary bg-primary/30",
  hole: "bg-destructive/60",
}

function AccountBar({ item, pieces }: { item: AccountTimeline; pieces: Piece[] }) {
  const start = day(pieces[0].from)
  const end = Math.max(...pieces.map(p => day(p.to)), item.closed_on ? day(item.closed_on) : 0)
  const total = end - start + 1
  return <div aria-hidden="true" className="relative h-3 w-full rounded bg-muted">
    {pieces.map(p => <span key={`${p.kind}-${p.from}-${p.to}`} className={`absolute top-0 h-3 rounded-sm ${tone[p.kind]}`}
      style={{ left: `${((day(p.from) - start) / total) * 100}%`, width: `${((day(p.to) - day(p.from) + 1) / total) * 100}%` }} />)}
    {item.closed_on && <span className="absolute -top-1 h-5 w-0.5 bg-foreground" style={{ left: `${((day(item.closed_on) - start + 1) / total) * 100}%` }} />}
  </div>
}

export function CoverageTimeline({ timeline }: { timeline: AccountTimeline[] }) {
  if (!timeline.length) return null
  return <section aria-labelledby="coverage-timeline" className="space-y-2">
    <h2 id="coverage-timeline" className="text-lg font-semibold">Timeline</h2>
    <ul className="space-y-3">
      {timeline.map(item => {
        const pieces = timelinePieces(item)
        return <li key={item.account_id} className="space-y-1 rounded border p-2 text-sm">
          <p className="break-words font-medium">{item.account}</p>
          <AccountBar item={item} pieces={pieces} />
          <ul className="space-y-0.5">
            {pieces.map(p => <li key={`${p.kind}-${p.from}-${p.to}`} className={p.kind === "hole" ? "font-medium text-destructive" : ""}>
              {p.from} to {p.to}: {label[p.kind]}</li>)}
            {item.closed_on && <li>Closed on {item.closed_on}: later days need no coverage</li>}
          </ul>
        </li>
      })}
    </ul>
  </section>
}
