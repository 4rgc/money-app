import type { ApprovalOperation, NewerChoice } from "./session"

export function removeSubmittedGeneration<T extends { generation: number }>(
  current: Record<string, T>,
  ids: Set<string>,
  submitted: Record<string, number>,
): Record<string, T> {
  return Object.fromEntries(Object.entries(current).filter(([id, value]) =>
    !ids.has(id) || value.generation !== submitted[id]
  ))
}

export function preserveNewerChoices(
  previous: Record<string, NewerChoice>,
  current: Record<string, { generation: number }>,
  resolved: Set<string>,
  operation?: ApprovalOperation,
  outcome?: NewerChoice["outcome"],
): Record<string, NewerChoice> {
  const next = { ...previous }
  if (!operation || !outcome) return next
  for (const submitted of operation.selected) {
    const draft = current[submitted.id]
    if (resolved.has(submitted.id) && draft &&
        draft.generation > (operation.editGenerations[submitted.id] ?? 0)) {
      next[submitted.id] = { submitted, outcome }
    }
  }
  return next
}
