import { createContext } from "react"
import type { MerchantReviewSession } from "./session-store"

export const MerchantReviewContext = createContext<MerchantReviewSession | null>(null)
