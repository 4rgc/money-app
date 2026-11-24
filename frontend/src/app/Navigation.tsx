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

const primaryRoutes: readonly RouteKey[] = [
  "overview",
  "review",
  "transactions",
  "imports",
  "rules",
]

type NavigationProps = {
  route: RouteKey
}

export function Navigation({ route }: NavigationProps) {
  const { isMobile, setOpenMobile } = useSidebar()
  const closeMobileNavigation = () => {
    if (isMobile) setOpenMobile(false)
  }

  return (
    <Sidebar collapsible="offcanvas" variant="sidebar">
      <SidebarHeader className="p-4">
        <a
          className="flex min-h-11 items-center gap-3 rounded-md text-sidebar-foreground"
          href="#overview"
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
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Workspace</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {primaryRoutes.map((key) => (
                <SidebarMenuItem key={key}>
                  <SidebarMenuButton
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
          <details
            className="developer-tools"
            open={route === "merchantReview"}
          >
            <summary>Developer tools</summary>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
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
