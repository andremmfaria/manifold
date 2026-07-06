import type { HTMLAttributes } from "react";
import { cn } from "../../lib/cn.js";

export type BadgeTone = "primary" | "muted" | "destructive";

const toneClasses: Record<BadgeTone, string> = {
  primary: "bg-primary/15 text-primary",
  muted: "bg-muted text-muted-foreground",
  destructive: "bg-destructive/15 text-destructive",
};

export function Badge({
  tone = "muted",
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { tone?: BadgeTone }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium",
        toneClasses[tone],
        className,
      )}
      {...props}
    />
  );
}
