import { useId } from "react";
import { relativeDependency, type ReviewFile } from "../lib/semantic-review";

/** Keep navigation native (buttons in document order); SVG only paints the import edges. */
export function ReviewArchitecture({
  files,
  select,
}: {
  files: readonly ReviewFile[];
  select(f: ReviewFile): void;
}) {
  const marker = useId();
  const groups = Array.from(
    Map.groupBy(
      files,
      (f) =>
        f.path
          .split("/")
          .slice(0, -1)
          .slice(0, f.path.startsWith("src/") ? 2 : 1)
          .join("/") || "Project root",
    ),
  );
  const nodes = groups.flatMap(([group, rows], col) =>
    rows
      .toSorted((a, b) => Number(a.status === "A") - Number(b.status === "A"))
      .map((f, row) => ({ group, f, x: 12 + col * 184, y: 38 + row * 80 })),
  );
  const byPath = new Map(nodes.map((n) => [n.f.key, n]));
  const w = Math.max(1, groups.length) * 184,
    h = 38 + Math.max(1, ...groups.map(([, rows]) => rows.length)) * 80;
  return (
    <div
      aria-label="Architecture diagram"
      className="max-h-[54vh] overflow-auto rounded-lg border border-border bg-card/50"
    >
      <div className="relative" style={{ minWidth: w, height: h }}>
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 text-muted-foreground"
          width={w}
          height={h}
        >
          <defs>
            <marker id={marker} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
              <path d="M0 0 L6 3 L0 6 Z" fill="currentColor" />
            </marker>
          </defs>
          {nodes.flatMap((n) =>
            Array.from(
              new Set(n.f.imports.map((i) => relativeDependency(n.f, i, files)?.key)),
            ).flatMap((k) => {
              const d = k && byPath.get(k);
              if (!d || d === n) return [];
              const same = d.x === n.x,
                right = d.x > n.x;
              const startX = n.x + (same ? 16 : right ? 151 : 0),
                startY = n.y + (same ? 47 : 24),
                endX = d.x + (same ? 28 : right ? 0 : 151),
                endY = d.y + (same ? 0 : 24);
              const midX = same ? n.x - 7 : (startX + endX) / 2;
              return (
                <path
                  key={n.f.key + "→" + k}
                  d={`M${startX} ${startY} C${midX} ${startY + 8} ${midX} ${endY - 8} ${endX} ${endY}`}
                  stroke="currentColor"
                  strokeWidth="1.2"
                  fill="none"
                  markerEnd={`url(#${marker})`}
                >
                  <title>
                    {n.f.path} imports {d.f.path}
                  </title>
                </path>
              );
            }),
          )}
        </svg>
        {groups.map(([group], i) => (
          <h3
            key={group}
            className="absolute top-3 truncate text-xs font-medium text-muted-foreground"
            style={{ left: 12 + i * 184, width: 158 }}
          >
            {group}
          </h3>
        ))}
        {nodes.map(({ f, x, y }) => (
          <button
            key={f.key}
            title={f.path}
            style={{ left: x, top: y, width: 151, height: 47 }}
            className={
              "absolute rounded-md border bg-card px-2 text-left text-xs hover:bg-muted " +
              (f.status === "A" ? "border-primary" : "border-dashed border-border")
            }
            onClick={() => select(f)}
          >
            <strong className="block truncate font-medium">{f.path.split("/").at(-1)}</strong>
            <span className="text-muted-foreground">
              {f.status === "A"
                ? "Added"
                : f.status === "D"
                  ? "Removed"
                  : f.status === "E"
                    ? "Existing dependency"
                    : "Modified"}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
