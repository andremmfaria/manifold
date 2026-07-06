import { useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { useAcceptInvite } from "../lib/queries.js";
import { Button } from "../components/ui/button.js";
import { Input } from "../components/ui/input.js";
import { Card } from "../components/ui/card.js";

export const Route = createFileRoute("/auth/invites/$token/accept")({
  component: AcceptInvitePage,
});

function AcceptInvitePage() {
  const { token } = Route.useParams();
  const acceptInvite = useAcceptInvite();
  const navigate = useNavigate();

  const [name, setName] = useState("");
  const [password, setPassword] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await acceptInvite.mutateAsync({ token, name, password });
      toast.success("Welcome to Manifold.");
      await navigate({ to: "/" });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Invite could not be accepted.");
    }
  }

  return (
    <Card className="w-full max-w-sm">
      <h1 className="text-2xl font-semibold">Accept your invite</h1>
      <p className="mt-1 text-xs text-muted-foreground">Set your name and password to sign in.</p>

      <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
        <div className="space-y-1">
          <label htmlFor="name" className="text-sm font-medium">
            Name
          </label>
          <Input id="name" required value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="space-y-1">
          <label htmlFor="password" className="text-sm font-medium">
            Password
          </label>
          <Input
            id="password"
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <Button type="submit" className="w-full" disabled={acceptInvite.isPending}>
          Create account
        </Button>
      </form>
    </Card>
  );
}
