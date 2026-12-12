import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { routes, type RouteKey } from "@/app/route"
import { Button } from "@/components/ui/button"
import { refreshInbox, useInbox } from "@/features/inbox/store"
import { useEffect } from "react"

const planningRoutes: readonly RouteKey[] = ["overview", "budgets", "recurring"]
const dataRoutes: readonly RouteKey[] = [
  "inbox",
  "review",
  "transactions",
  "imports",
  "rules",
  "backup",
  "paypalReconciliation",
]

type NavigationProps = {
  route: RouteKey
}

export function Navigation({ route }: NavigationProps) {
  const { isMobile, setOpenMobile } = useSidebar()
  const { count } = useInbox()
  useEffect(() => { if (route !== "inbox") void refreshInbox() }, [route])
  useEffect(() => {
    const recount = () => void refreshInbox()
    const events = ["focus", "paypal-import-finalized", "ledger-transactions-updated"]
    for (const name of events) window.addEventListener(name, recount)
    return () => { for (const name of events) window.removeEventListener(name, recount) }
  }, [])
  const closeMobileNavigation = () => {
    if (isMobile) setOpenMobile(false)
  }

  return (
    <Sidebar collapsible="offcanvas" variant="sidebar">
      <SidebarHeader className="p-4">
        <a
          className="flex min-h-11 items-center gap-3 rounded-md text-sidebar-foreground"
          href="#overview"
          onClick={closeMobileNavigation}
        >
          <span
            aria-hidden="true"
            className="grid size-9 place-items-center rounded-md bg-sidebar-primary font-semibold text-sidebar-primary-foreground"
          >
            L
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="font-semibold">Local Ledger</span>
            <span className="text-xs text-muted-foreground">
              Personal finance · local
            </span>
          </span>
        </a>
        {isMobile && <Button variant="outline" className="min-h-11 w-full whitespace-normal"
          onClick={() => setOpenMobile(false)}>Close navigation</Button>}
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Planning</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {planningRoutes.map((key) => (
                <SidebarMenuItem key={key}>
                  <SidebarMenuButton
                    className="h-auto min-h-11 min-w-11 [&>span:last-child]:whitespace-normal [&>span:last-child]:overflow-visible [&>span:last-child]:text-clip"
                    isActive={route === key}
                    render={
                      <a
                        href={routes[key].hash}
                        aria-current={route === key ? "page" : undefined}
                        onClick={closeMobileNavigation}
                      />
                    }
                  >
                    <span>{routes[key].title}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>Data</SidebarGroupLabel>
          <SidebarGroupContent><SidebarMenu>{dataRoutes.map(key =>
            <SidebarMenuItem key={key}><SidebarMenuButton className="h-auto min-h-11 min-w-11 [&>span:last-child]:whitespace-normal [&>span:last-child]:overflow-visible [&>span:last-child]:text-clip" isActive={route === key}
              render={<a href={routes[key].hash} aria-current={route === key ? "page" : undefined} onClick={closeMobileNavigation} />}>
              <span>{routes[key].title}{key === "inbox" && !!count && <><span aria-hidden="true" className="ms-2 rounded-full bg-sidebar-primary px-2 text-xs text-sidebar-primary-foreground">{count}</span>
                <span className="sr-only"> ({count} open)</span></>}</span>
            </SidebarMenuButton></SidebarMenuItem>)}</SidebarMenu></SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <details
            className="developer-tools"
            open={route === "merchantReview"}
          >
            <summary className="min-h-11!">Developer tools</summary>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    className="h-auto min-h-11 min-w-11 [&>span:last-child]:whitespace-normal [&>span:last-child]:overflow-visible [&>span:last-child]:text-clip"
                    isActive={route === "merchantReview"}
                    render={
                      <a
                        href={routes.merchantReview.hash}
                        aria-current={
                          route === "merchantReview" ? "page" : undefined
                        }
                        onClick={closeMobileNavigation}
                      />
                    }
                  >
                    <span>Merchant identity evaluation</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </details>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="p-4">
        <p className="text-xs text-muted-foreground">Local-only application</p>
      </SidebarFooter>
    </Sidebar>
  )
}
