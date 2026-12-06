import type { CategorizationGroup, Source } from "@/lib/api/categorization"
import type { ApprovalOperation } from "./session"

type PageResult =
  | { status: "ok"; value: { groups: CategorizationGroup[]; total: number } }
  | { status: "failed" | "aborted" | "conflict" | "uncertain" | "rejected"; message: string }

export type ApprovalRecovery =
  | { status: "reviewed"; groups: Map<string, CategorizationGroup> }
  | { status: "unresolved"; reason: string }

export async function recoverApproval(
  operation: ApprovalOperation,
  readPage: (source: Source, offset: number, fingerprint?: string) => Promise<PageResult>,
): Promise<ApprovalRecovery> {
  const groups = new Map<string, CategorizationGroup>()
  let offset = 0
  let total: number
  do {
    const result = await readPage(operation.source, offset, operation.fingerprint)
    if (result.status !== "ok") {
      return { status: "unresolved", reason: "Could not reload all saved groups." }
    }
    total = result.value.total
    for (const group of result.value.groups) groups.set(group.id, group)
    if (result.value.groups.length === 0) break
    offset += result.value.groups.length
  } while (offset < total)

  if (!operation.selected.every(({ id }) => groups.get(id)?.status === "approved")) {
    return {
      status: "unresolved",
      reason: "Some submitted groups are still pending, stale, or missing.",
    }
  }
  return { status: "reviewed", groups }
}
