import type { ReactNode } from "react";
import { cn } from "../lib/utils";

/** Scroll viewport and row inset for a Workspace source list. */
export function WorkspaceSourceList({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-slot="workspace-source-list"
      aria-label={label}
      className={cn("min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-3", className)}
    >
      {children}
    </div>
  );
}
