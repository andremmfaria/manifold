import { createFileRoute, Link } from "@tanstack/react-router";
import { useAccounts, useConnections, useTransactions } from "../lib/queries.js";
import { Card, CardHeader, CardTitle } from "../components/ui/card.js";
import { buttonVariants } from "../components/ui/button.js";

export const Route = createFileRoute("/")({
  component: OverviewPage,
});

function formatAmount(amount: number, currency: string): string {
  return new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(amount);
}

function OverviewPage() {
  const { data: accounts } = useAccounts();
  const { data: connections } = useConnections();
  const { data: transactions } = useTransactions({});

  const hasConnections = (connections?.length ?? 0) > 0;
  const totalBalance = 0; // v0 overview keeps balance display minimal; per-account balances live on /accounts.
  const now = Date.now();
  const recentCount =
    transactions?.filter((t) => now - new Date(t.posted_at).getTime() < 24 * 60 * 60 * 1000)
      .length ?? 0;
  const lastSync = connections
    ?.map((c) => c.last_sync_at)
    .filter(Boolean)
    .sort()
    .at(-1);

  if (!hasConnections) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center rounded-lg border border-dashed border-border p-12 text-center">
        <h2 className="text-sm font-medium">No connections found — add your first provider</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Connect a JSON import to start seeing accounts, balances, and transactions.
        </p>
        <Link to="/connections" className={buttonVariants({ className: "mt-4" })}>
          Add connection
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Overview</h1>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader>
            <CardTitle>Total balance</CardTitle>
          </CardHeader>
          <div className="text-2xl font-semibold tabular-nums text-primary">
            {formatAmount(totalBalance, "GBP")}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{accounts?.length ?? 0} accounts</p>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Sync status</CardTitle>
          </CardHeader>
          <div className="text-sm">{lastSync ? "Synced" : "Syncing…"}</div>
          <p className="mt-1 text-xs text-muted-foreground">
            {lastSync ? `Last synced ${new Date(lastSync).toLocaleString()}` : "No sync yet"}
          </p>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
          </CardHeader>
          <div className="text-2xl font-semibold tabular-nums">{recentCount}</div>
          <p className="mt-1 text-xs text-muted-foreground">transactions in last 24h</p>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Connections</CardTitle>
          </CardHeader>
          <div className="text-2xl font-semibold tabular-nums">{connections?.length ?? 0}</div>
          <p className="mt-1 text-xs text-muted-foreground">active connections</p>
        </Card>
      </div>
    </div>
  );
}
