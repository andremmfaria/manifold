import { createRootRoute, Outlet } from "@tanstack/react-router";
import { Toaster } from "sonner";
import { AppShell } from "../components/app-shell.js";

export const Route = createRootRoute({
  component: RootComponent,
});

function RootComponent() {
  return (
    <>
      <AppShell>
        <Outlet />
      </AppShell>
      <Toaster position="top-right" />
    </>
  );
}
