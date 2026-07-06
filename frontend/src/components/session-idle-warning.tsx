import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "./ui/button.js";
import { useInstanceSettings, useLogout } from "../lib/queries.js";

const WARNING_WINDOW_MINUTES = 1;

const ACTIVITY_EVENTS = ["mousedown", "keydown", "touchstart"] as const;

/** Session idle-warning modal (design-brief.md §6) — "Continue session" / "Log out". */
export function SessionIdleWarning() {
  const { data: instanceSettings } = useInstanceSettings();
  // Real configured value (system-design.md §6, InstanceSettings.session_idle_timeout_minutes),
  // not a hardcoded mirror of the backend's own default — falls back to 30
  // only until the /settings/instance query resolves.
  const idleTimeoutMinutes = instanceSettings?.session_idle_timeout_minutes ?? 30;

  const [showWarning, setShowWarning] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(WARNING_WINDOW_MINUTES * 60);
  // Reading the clock is an effect (impure for render), not initial render
  // state — seeded in the mount effect below, not via useRef(Date.now()).
  const lastActivity = useRef(0);
  const qc = useQueryClient();
  const logout = useLogout();

  useEffect(() => {
    lastActivity.current = Date.now();
    const onActivity = () => {
      lastActivity.current = Date.now();
      setShowWarning(false);
    };
    for (const evt of ACTIVITY_EVENTS) window.addEventListener(evt, onActivity);
    return () => {
      for (const evt of ACTIVITY_EVENTS) window.removeEventListener(evt, onActivity);
    };
  }, []);

  // "Latest ref" pattern: the interval below is intentionally created once
  // (empty deps) rather than recreated whenever the mutation object's
  // identity changes every render — it always calls the *current*
  // logout/timeout via these refs instead.
  const logoutRef = useRef(logout);
  useEffect(() => {
    logoutRef.current = logout;
  }, [logout]);
  const idleTimeoutMinutesRef = useRef(idleTimeoutMinutes);
  useEffect(() => {
    idleTimeoutMinutesRef.current = idleTimeoutMinutes;
  }, [idleTimeoutMinutes]);

  useEffect(() => {
    const interval = setInterval(() => {
      const timeoutMinutes = idleTimeoutMinutesRef.current;
      const warningWindowMinutes = Math.min(WARNING_WINDOW_MINUTES, timeoutMinutes / 2);
      const warningAtMs = (timeoutMinutes - warningWindowMinutes) * 60_000;
      const timeoutMs = timeoutMinutes * 60_000;
      const idleFor = Date.now() - lastActivity.current;
      if (idleFor >= timeoutMs) {
        logoutRef.current.mutate();
      } else if (idleFor >= warningAtMs) {
        setShowWarning(true);
        setSecondsLeft(Math.max(0, Math.round((timeoutMs - idleFor) / 1000)));
      }
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  if (!showWarning) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="idle-warning-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6 shadow-xl">
        <h2 id="idle-warning-title" className="text-sm font-medium">
          Your session is about to expire
        </h2>
        <p className="mt-2 text-xs text-muted-foreground">
          You'll be signed out in {secondsLeft}s due to inactivity.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => logout.mutate()}>
            Log out
          </Button>
          <Button
            onClick={() => {
              lastActivity.current = Date.now();
              setShowWarning(false);
              void qc.invalidateQueries({ queryKey: ["me"] });
            }}
          >
            Continue session
          </Button>
        </div>
      </div>
    </div>
  );
}
