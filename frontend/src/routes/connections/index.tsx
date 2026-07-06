import { useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { useConnections, useCreateJsonImportConnection, useSyncRuns } from "../../lib/queries.js";
import { apiClient } from "../../lib/api-client.js";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardHeader, CardTitle } from "../../components/ui/card.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Input } from "../../components/ui/input.js";

export const Route = createFileRoute("/connections/")({
  component: ConnectionsPage,
});

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      resolve(result.split(",")[1] ?? "");
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function ConnectionsPage() {
  const { data: connections } = useConnections();
  const createConnection = useCreateJsonImportConnection();
  const [displayName, setDisplayName] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const file = fileInputRef.current?.files?.[0];
    if (!file) {
      toast.error("Choose a JSON file to import.");
      return;
    }
    try {
      const content_base64 = await fileToBase64(file);
      await createConnection.mutateAsync({
        display_name: displayName || file.name,
        source: { kind: "file", filename: file.name, content_base64 },
      });
      toast.success("Connection created — sync started.");
      setDisplayName("");
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create connection.");
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Connections</h1>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Add connection — JSON import</CardTitle>
        </CardHeader>
        <form className="space-y-4" onSubmit={handleCreate}>
          <div className="space-y-1">
            <label htmlFor="display_name" className="text-sm font-medium">
              Display name
            </label>
            <Input
              id="display_name"
              placeholder="e.g. Wise EUR"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="file" className="text-sm font-medium">
              Import file
            </label>
            <input
              ref={fileInputRef}
              id="file"
              type="file"
              accept="application/json"
              required
              className="block w-full text-sm text-muted-foreground file:mr-4 file:rounded-md file:border-0 file:bg-secondary file:px-3 file:py-1.5 file:text-sm"
            />
          </div>
          <Button type="submit" disabled={createConnection.isPending}>
            Add connection
          </Button>
        </form>
      </Card>

      {connections && connections.length === 0 && (
        <div className="rounded-lg border border-dashed border-border p-12 text-center">
          <h2 className="text-sm font-medium">No connections found — add your first provider</h2>
        </div>
      )}

      <div className="space-y-4">
        {connections?.map((conn) => (
          <ConnectionCard
            key={conn.id}
            connectionId={conn.id}
            displayName={conn.display_name}
            status={conn.status}
            lastSyncAt={conn.last_sync_at}
          />
        ))}
      </div>
    </div>
  );
}

function ConnectionCard({
  connectionId,
  displayName,
  status,
  lastSyncAt,
}: {
  connectionId: string;
  displayName: string;
  status: string;
  lastSyncAt: string | null | undefined;
}) {
  const { data: syncRuns } = useSyncRuns(connectionId);
  const qc = useQueryClient();
  const [syncing, setSyncing] = useState(false);
  const latestRun = syncRuns?.[0];

  async function handleSyncNow() {
    setSyncing(true);
    try {
      await apiClient.POST("/connections/{id}/sync-now", {
        params: { path: { id: connectionId } },
      });
      toast.success("Sync started.");
      void qc.invalidateQueries({ queryKey: ["sync-runs", connectionId] });
    } catch {
      toast.error("Could not start sync.");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <Card>
      <div className="flex items-center justify-between">
        <div>
          <div className="text-sm font-medium">{displayName}</div>
          <div className="text-xs text-muted-foreground">
            {lastSyncAt ? `Last synced ${new Date(lastSyncAt).toLocaleString()}` : "Never synced"}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={status === "connected" ? "primary" : "destructive"}>{status}</Badge>
          <Button variant="ghost" size="sm" onClick={handleSyncNow} disabled={syncing}>
            <RefreshCw className={syncing ? "size-4 animate-spin" : "size-4"} />
            Sync now
          </Button>
        </div>
      </div>
      {latestRun && (
        <div className="mt-3 border-t border-border pt-3 text-xs text-muted-foreground">
          Last run:{" "}
          <Badge tone={latestRun.status === "ok" ? "primary" : "destructive"}>
            {latestRun.status}
          </Badge>{" "}
          {latestRun.records_fetched} records
          {latestRun.error_message && (
            <span className="text-destructive"> — {latestRun.error_message}</span>
          )}
        </div>
      )}
    </Card>
  );
}
