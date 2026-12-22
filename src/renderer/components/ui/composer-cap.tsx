import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** Floating supporting strip detached cleanly above the shared chat composer. */
export function ComposerCap({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      {...props}
      className={cn(
        "@container/worktree relative mx-2 mb-2 flex min-w-0 flex-col rounded-[10px] border border-hairline bg-card/95 px-3 py-1.5 shadow-[inset_0_1px_0_var(--surface-rim),0_6px_20px_-8px_hsl(var(--shadow)/0.42)] backdrop-blur-md empty:hidden has-[[data-slot=inset-disclosures]]:mx-0 has-[[data-slot=inset-disclosures]]:bg-composer/95 has-[[data-slot=inset-disclosures]]:px-1.5 has-[[data-slot=inset-disclosures]]:py-1",
        className,
      )}
    />
  );
}
