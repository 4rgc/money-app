import type { PayPalProblemKind } from "../../lib/api/ledger-client"

export function paypalProblemLabel(kind?: PayPalProblemKind | null) {
  return {
    missing_cad_evidence: "Missing authoritative CAD evidence",
    conflicting_relationships: "Conflicting PayPal relationships",
    unsupported_lifecycle: "Unsupported PayPal lifecycle",
    personal_payment_received: "Personal payment received",
    unclassified: "Earlier interpretation needs review",
  }[kind ?? "unclassified"]
}
