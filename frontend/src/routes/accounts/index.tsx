import { createFileRoute } from "@tanstack/react-router";
import { useAccounts } from "../../lib/queries.js";
import { Card } from "../../components/ui/card.js";
import { Badge } from "../../components/ui/badge.js";

export const Route = createFileRoute("/accounts/")({
  component: AccountsPage,
});

function AccountsPage() {
  const { data: accounts, isLoading } = useAccounts();

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Accounts</h1>
      {isLoading && <p className="text-xs text-muted-foreground">Loading…</p>}
      {accounts && accounts.length === 0 && (
        <div className="rounded-lg border border-dashed border-border p-12 text-center">
          <h2 className="text-sm font-medium">No accounts yet</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Accounts appear once a connection has synced.
          </p>
        </div>
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {accounts?.map((account) => (
          <Card key={account.id}>
            <div className="flex items-start justify-between">
              <div>
                <div className="text-sm font-medium">{account.name}</div>
                <div className="text-xs text-muted-foreground">
                  {account.type} · {account.currency}
                </div>
              </div>
              <Badge tone={account.status === "connected" ? "primary" : "destructive"}>
                {account.status}
              </Badge>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
