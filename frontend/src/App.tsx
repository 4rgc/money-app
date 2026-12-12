import { useEffect, useRef, useState, type ComponentType } from "react"
import { AppShell } from "@/app/AppShell"
import { routeFromHash, routes, type RouteKey } from "@/app/route"
import { ImportsScreen, ImportsSessionProvider } from "@/features/imports"
import { MerchantReviewScreen, MerchantReviewSessionProvider } from "@/features/merchant-review"
import { OverviewScreen } from "@/features/overview"
import { OverviewSessionProvider } from "@/features/overview/session"
import { BudgetsScreen } from "@/features/budgets"
import { BudgetsSessionProvider } from "@/features/budgets/session"
import { RecurringScreen } from "@/features/recurring"
import { RecurringSessionProvider } from "@/features/recurring/session"
import { BackupScreen } from "@/features/backup"
import { BackupSessionProvider } from "@/features/backup/session"
import { WorkspaceBoundary } from "@/app/WorkspaceBoundary"
import { ReviewScreen } from "@/features/review"
import { InboxScreen } from "@/features/inbox"
import { RulesScreen } from "@/features/rules"
import { TransactionsScreen, TransactionsSessionProvider } from "@/features/transactions"
import { ReviewSessionProvider } from "@/features/review/session"
import { RulesSessionProvider } from "@/features/rules/session"
import { ReconciliationScreen } from "@/features/paypal-reconciliation"

const screens = {
  overview: OverviewScreen,
  budgets: BudgetsScreen,
  recurring: RecurringScreen,
  backup: BackupScreen,
  paypalReconciliation: ReconciliationScreen,
  inbox: InboxScreen,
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
    <WorkspaceBoundary><BackupSessionProvider><ReviewSessionProvider>
      <RulesSessionProvider>
        <TransactionsSessionProvider>
          <ImportsSessionProvider>
            <MerchantReviewSessionProvider>
              <OverviewSessionProvider><BudgetsSessionProvider><RecurringSessionProvider>
                <AppShell route={route} screen={Screen} />
              </RecurringSessionProvider></BudgetsSessionProvider></OverviewSessionProvider>
            </MerchantReviewSessionProvider>
          </ImportsSessionProvider>
        </TransactionsSessionProvider>
      </RulesSessionProvider>
    </ReviewSessionProvider></BackupSessionProvider></WorkspaceBoundary>
  )
}

export default App
