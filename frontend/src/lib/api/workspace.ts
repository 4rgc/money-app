let identity: string | null = null
export function workspaceIdentity() { return identity }
export function bindWorkspaceIdentity(value: string) {
  if (!value || (identity !== null && identity !== value)) throw new Error("Workspace identity changed; reload the app.")
  identity = value
}
