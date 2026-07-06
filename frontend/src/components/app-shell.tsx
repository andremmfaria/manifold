import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  LayoutDashboard,
  ArrowLeftRight,
  Landmark,
  Plug,
  PanelLeftClose,
  PanelLeftOpen,
  LogOut,
} from "lucide-react";
import { useMe, useLogout } from "../lib/queries.js";
import { ThemeSwitcher } from "./theme-switcher.js";
import { cn } from "../lib/cn.js";
import { SessionIdleWarning } from "./session-idle-warning.js";

const NAV_ITEMS = [
  { to: "/", label: "Overview", icon: LayoutDashboard },
  { to: "/transactions", label: "Transactions", icon: ArrowLeftRight },
  { to: "/accounts", label: "Accounts", icon: Landmark },
  { to: "/connections", label: "Connections", icon: Plug },
] as const;

/** Routes reachable without a session — everything else redirects to /login. */
function isAuthExemptPath(pathname: string): boolean {
  return pathname === "/login" || pathname.startsWith("/auth/invites/");
}

export function AppShell({ children }: { children: ReactNode }) {
  const { data: me, isLoading } = useMe();
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem("manifold-sidebar-collapsed") === "1",
  );
  const logout = useLogout();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem("manifold-sidebar-collapsed", next ? "1" : "0");
      return next;
    });
  }

  // Server-side enforcement is what actually matters (system-design.md §11:
  // "hiding a nav item is UX, not security") — this redirect is purely so an
  // unauthenticated visitor lands on /login instead of a broken data screen,
  // and a signed-in visitor doesn't sit on the bootstrap/login form.
  useEffect(() => {
    if (isLoading) return;
    if (!me && !isAuthExemptPath(pathname)) {
      void navigate({ to: "/login" });
    } else if (me && pathname === "/login") {
      void navigate({ to: "/" });
    }
  }, [isLoading, me, pathname, navigate]);

  // Unauthenticated (or still resolving): bare centered layout — used by
  // /login and /auth/invites/$token/accept, no sidebar/topbar chrome.
  if (isLoading || !me) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <div className="absolute right-6 top-6">
          <ThemeSwitcher />
        </div>
        {isAuthExemptPath(pathname) ? children : null}
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      <aside
        className={cn(
          "flex flex-col border-r border-sidebar-border bg-sidebar transition-[width]",
          collapsed ? "w-16" : "w-64",
        )}
      >
        <div className="flex items-center justify-between px-3 py-4">
          {!collapsed && (
            <span className="text-sm font-semibold text-sidebar-foreground">Manifold</span>
          )}
          <button
            type="button"
            onClick={toggleCollapsed}
            className="flex size-7 items-center justify-center rounded-md text-sidebar-foreground hover:bg-sidebar-accent"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? (
              <PanelLeftOpen className="size-4" />
            ) : (
              <PanelLeftClose className="size-4" />
            )}
          </button>
        </div>
        <nav className="flex-1 space-y-1 px-2">
          {NAV_ITEMS.map((item) => {
            const active = pathname === item.to;
            return (
              <Link
                key={item.to}
                to={item.to}
                className={cn(
                  "flex items-center gap-3 rounded-md px-3 py-2 text-sm text-sidebar-foreground hover:bg-sidebar-accent",
                  active && "bg-sidebar-primary/10 text-sidebar-primary",
                )}
              >
                <item.icon className="size-4 shrink-0" />
                {!collapsed && <span>{item.label}</span>}
              </Link>
            );
          })}
        </nav>
        <div className="border-t border-sidebar-border p-2">
          <button
            type="button"
            onClick={() => logout.mutate()}
            className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm text-sidebar-foreground hover:bg-sidebar-accent"
          >
            <LogOut className="size-4 shrink-0" />
            {!collapsed && <span>Log out</span>}
          </button>
        </div>
      </aside>

      <div className="flex flex-1 flex-col">
        <header className="flex h-14 items-center justify-between border-b border-border px-6">
          <div className="text-sm text-muted-foreground">
            {me.name} <span className="text-xs">· {me.is_admin ? "Admin" : "User"}</span>
          </div>
          <ThemeSwitcher />
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 p-6">{children}</main>
      </div>

      <SessionIdleWarning />
    </div>
  );
}
