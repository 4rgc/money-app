import { useEffect, useRef, useState, type ComponentType } from "react"
import { AppShell } from "@/app/AppShell"
import { routeFromHash, routes, type RouteKey } from "@/app/route"
import { ImportsScreen, ImportsSessionProvider } from "@/features/imports"
import { MerchantReviewScreen, MerchantReviewSessionProvider } from "@/features/merchant-review"
import { OverviewScreen } from "@/features/overview"
import { ReviewScreen } from "@/features/review"
import { RulesScreen } from "@/features/rules"
import { TransactionsScreen, TransactionsSessionProvider } from "@/features/transactions"
import { ReviewSessionProvider } from "@/features/review/session"
import { RulesSessionProvider } from "@/features/rules/session"

const screens = {
  overview: OverviewScreen,
  review: ReviewScreen,
  transactions: TransactionsScreen,
  imports: ImportsScreen,
  rules: RulesScreen,
  merchantReview: MerchantReviewScreen,
} satisfies Record<RouteKey, ComponentType>

export function App() {
  const [route, setRoute] = useState<RouteKey>(() =>
    routeFromHash(window.location.hash),
  )
  const previousRoute = useRef<RouteKey | null>(null)

  useEffect(() => {
    const syncRoute = () => setRoute(routeFromHash(window.location.hash))
    window.addEventListener("hashchange", syncRoute)
    return () => window.removeEventListener("hashchange", syncRoute)
  }, [])

  useEffect(() => {
    document.title = `${routes[route].title} · Local Ledger`
    if (previousRoute.current !== null && previousRoute.current !== route) {
      document.getElementById("main-heading")?.focus()
    }
    previousRoute.current = route
  }, [route])

  const Screen = screens[route]

  return (
    <ReviewSessionProvider>
      <RulesSessionProvider>
        <TransactionsSessionProvider>
          <ImportsSessionProvider>
            <MerchantReviewSessionProvider>
              <AppShell route={route} screen={Screen} />
            </MerchantReviewSessionProvider>
          </ImportsSessionProvider>
        </TransactionsSessionProvider>
      </RulesSessionProvider>
    </ReviewSessionProvider>
  )
}

export default App
