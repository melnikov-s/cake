/* Adapted from Vercel AI Elements prompt-input.tsx at 0c1f5e8c75273f0e95c8faa031544a8aa2bb1a5b (Apache-2.0). Removed AI SDK and upload hooks. */
import type { ComponentProps } from "react";
import { Textarea } from "../ui/textarea";
import { cn } from "@/lib/utils";

export function Composer({ className, ...props }: ComponentProps<"form">) {
  return (
    <form
      className={cn(
        "rounded-[14px] border border-hairline bg-card p-2.5 shadow-[inset_0_1px_0_var(--surface-rim),0_14px_36px_-14px_hsl(var(--shadow)/0.56),0_2px_8px_hsl(var(--shadow)/0.14)] transition-[border-color,box-shadow] focus-within:border-accent/45 focus-within:ring-3 focus-within:ring-accent/15",
        className,
      )}
      {...props}
    />
  );
}

/** Three lines for the field of a chat's message box, also while it is empty. A phone on its side
 * has no room for that, least of all above its keyboard. */
export const messageFieldClassName = "min-h-22 [@media(max-height:420px)]:min-h-10";

export function ComposerInput({ className, ...props }: ComponentProps<typeof Textarea>) {
  return (
    <Textarea
      rows={1}
      className={cn(
        "min-h-10 max-h-80 touch:max-h-[30dvh] touch:text-base w-full resize-none overflow-y-auto rounded-none border-0 bg-transparent px-2 py-2 text-sm leading-6 outline-none focus-visible:ring-0 [field-sizing:content] placeholder:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function ComposerToolbar({
  className,
  separated = false,
  ...props
}: ComponentProps<"div"> & { separated?: boolean }) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 pt-1.5",
        separated && "border-t border-hairline-subtle pt-2",
        className,
      )}
      {...props}
    />
  );
}
