import type { ComponentType } from "react"
import { Badge } from "@/components/ui/badge"
import { Separator } from "@/components/ui/separator"
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar"
import { Navigation } from "@/app/Navigation"
import { routes, type RouteKey } from "@/app/route"

type AppShellProps = {
  route: RouteKey
  screen: ComponentType
}

export function AppShell({ route, screen: Screen }: AppShellProps) {
  return (
    <SidebarProvider>
      <a
        className="skip-link"
        href="#main-heading"
        onClick={(event) => {
          event.preventDefault()
          document.getElementById("main-heading")?.focus()
        }}
      >
        Skip to content
      </a>
      <Navigation route={route} />
      <SidebarInset className="min-w-0">
        <header className="flex min-h-16 flex-wrap items-center gap-3 border-b px-4 py-3 md:px-8">
          <SidebarTrigger aria-label="Toggle navigation" />
          <Separator orientation="vertical" className="!h-6" />
          <div className="flex min-w-0 grow basis-48 flex-wrap items-center justify-between gap-3">
            <h1
              id="main-heading"
              className="min-w-0 break-words text-xl font-semibold tracking-tight"
              tabIndex={-1}
            >
              {routes[route].title}
            </h1>
            <Badge variant="outline" className="block h-auto max-w-full overflow-visible whitespace-normal break-words">Local workspace</Badge>
          </div>
        </header>
        <div className="min-w-0 p-4 md:p-8">
          <Screen />
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}
