import type { ReactNode } from "react";

/** Stands in for a file that has no view of its own. */
export function FileCard({
  name,
  detail,
  children,
}: {
  name: string;
  detail: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-48 w-full flex-col items-center justify-center gap-3 rounded-lg border border-border/75 bg-card/50 p-6 text-center">
      <div className="max-w-full">
        <p className="text-sm font-medium break-words text-foreground">{name}</p>
        <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
      </div>
      {children && <div className="flex flex-wrap justify-center gap-2">{children}</div>}
    </div>
  );
}

export function formatBytes(byteSize: number) {
  if (byteSize < 1_024) return `${byteSize} B`;
  if (byteSize < 1_048_576) return `${(byteSize / 1_024).toFixed(1)} KB`;
  if (byteSize < 1_073_741_824) return `${(byteSize / 1_048_576).toFixed(1)} MB`;
  return `${(byteSize / 1_073_741_824).toFixed(1)} GB`;
}
