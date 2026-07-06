import { useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { useInstanceSettings, useBootstrap, useLogin } from "../lib/queries.js";
import { Button } from "../components/ui/button.js";
import { Input } from "../components/ui/input.js";
import { Card } from "../components/ui/card.js";

export const Route = createFileRoute("/login")({
  component: LoginPage,
});

function LoginPage() {
  const { data: settings, isLoading } = useInstanceSettings();
  const bootstrap = useBootstrap();
  const login = useLogin();
  const navigate = useNavigate();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(true);

  if (isLoading) return null;

  const hasAdmin = settings?.has_admin ?? false;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (hasAdmin) {
        await login.mutateAsync({ email, password, remember_me: rememberMe });
      } else {
        await bootstrap.mutateAsync({ name, email, password });
        toast.success("Instance bootstrapped — you're the Admin.");
      }
      await navigate({ to: "/" });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  return (
    <Card className="w-full max-w-sm">
      <h1 className="text-2xl font-semibold">{settings?.instance_name ?? "Manifold"}</h1>
      <p className="mt-1 text-xs text-muted-foreground">
        {hasAdmin
          ? "Sign in to your account."
          : "Create the first Admin account for this instance."}
      </p>

      <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
        {!hasAdmin && (
          <div className="space-y-1">
            <label htmlFor="name" className="text-sm font-medium">
              Name
            </label>
            <Input id="name" required value={name} onChange={(e) => setName(e.target.value)} />
          </div>
        )}
        <div className="space-y-1">
          <label htmlFor="email" className="text-sm font-medium">
            Email
          </label>
          <Input
            id="email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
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
        {hasAdmin && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
            />
            Keep me signed in on this device
          </label>
        )}
        <Button type="submit" className="w-full" disabled={bootstrap.isPending || login.isPending}>
          {hasAdmin ? "Sign in" : "Create Admin account"}
        </Button>
      </form>

      {hasAdmin && (
        <p className="mt-4 text-xs text-muted-foreground">
          New here? Ask an administrator for an invite.
        </p>
      )}
    </Card>
  );
}
