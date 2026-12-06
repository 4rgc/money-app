import { useState, type ReactNode } from "react"
import { createApiClient } from "@/lib/api/client"
import { MerchantReviewContext } from "./session-context"
import { MerchantReviewSession } from "./session-store"

export function MerchantReviewSessionProvider({ children }: { children: ReactNode }) {
  const [session] = useState(() => new MerchantReviewSession(createApiClient()))
  return <MerchantReviewContext value={session}>{children}</MerchantReviewContext>
}
