import { useId, type ReactNode } from "react";

/** One part of the merge queue view: a heading with its actions, and a list or a state. */
export function MergeQueueSection({
  title,
  detail,
  actions,
  children,
}: {
  title: string;
  detail?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="grid min-w-0 gap-1.5">
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id={titleId} className="text-sm font-semibold">
          {title}
        </h2>
        {detail && <span className="text-xs text-muted-foreground tabular-nums">{detail}</span>}
        {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}
