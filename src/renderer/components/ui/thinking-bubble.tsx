import { cn } from "@/lib/utils";

export function ThinkingDots() {
  return (
    <>
      <span className="size-1 rounded-full bg-muted-foreground/70 motion-safe:animate-pulse [animation-delay:-400ms]" />
      <span className="size-1 rounded-full bg-muted-foreground/70 motion-safe:animate-pulse [animation-delay:-200ms]" />
      <span className="size-1 rounded-full bg-muted-foreground/70 motion-safe:animate-pulse" />
    </>
  );
}

/** A quiet, compact sign beside a character that it prepares an answer. */
export function ThinkingBubble({ className }: { className?: string }) {
  return (
    <span
      role="status"
      aria-label="Thinking"
      className={cn(
        "inline-flex h-6 w-9 items-center justify-center gap-1 rounded-full border border-border bg-card shadow-sm",
        className,
      )}
    >
      <ThinkingDots />
      <span className="absolute -bottom-1 left-1.5 size-1.5 rounded-full border border-border bg-card" />
    </span>
  );
}
