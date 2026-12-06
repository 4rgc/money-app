import { useState, type ReactNode } from "react"
import { createApiClient } from "@/lib/api/client"
import { RulesContext } from "./session-context"
import { RulesSession } from "./session-store"

export function RulesSessionProvider({ children }: { children: ReactNode }) {
  const [session] = useState(() => new RulesSession(createApiClient()))
  return <RulesContext value={session}>{children}</RulesContext>
}
