import { createContext } from "react"
import type { RulesSession } from "./session-store"

export const RulesContext = createContext<RulesSession | null>(null)
