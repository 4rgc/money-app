import type { AccountTimeline } from "../../lib/api/ledger.ts"

export type Piece = { from: string; to: string; kind: "covered" | "inferred" | "hole" }

export function timelinePieces(item: AccountTimeline): Piece[] {
  return [
    ...item.ranges.map((r): Piece => ({ from: r.from, to: r.to, kind: r.inferred ? "inferred" : "covered" })),
    ...item.holes.map((h): Piece => ({ ...h, kind: "hole" })),
  ].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
}
