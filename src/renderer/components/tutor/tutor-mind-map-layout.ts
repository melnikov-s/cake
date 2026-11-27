import type { TutorMindMap, TutorMindMapNode } from "../../../contracts/tutor/tutor-mind-map";
import { tutorMindMapRanks } from "../../../contracts/tutor/tutor-mind-map-topology";

export const mindMapNodeWidth = 142;
export const mindMapNodeHeight = 64;
const outerPadding = 12;
const columnStep = mindMapNodeWidth + 16;
const rowStep = mindMapNodeHeight + 42;

type Position = { x: number; y: number; rank: number };

export function tutorMindMapLayout(map: TutorMindMap) {
  const ranks = tutorMindMapRanks(map);
  const rows: TutorMindMapNode[][] = [];
  for (const node of map.nodes) {
    const rank = ranks.get(node.id) ?? 0;
    (rows[rank] ??= []).push(node);
  }
  const columns = Math.max(1, ...rows.map((row) => row.length));
  const rowWidth = (count: number) => (count - 1) * columnStep + mindMapNodeWidth;
  const contentWidth = rowWidth(columns);
  const nodes = rows.flatMap((row, rank) =>
    row.map((node, column) => ({
      node,
      rank,
      x: outerPadding + (contentWidth - rowWidth(row.length)) / 2 + column * columnStep,
      y: outerPadding + rank * rowStep,
    })),
  );
  const byId = new Map(nodes.map((position) => [position.node.id, position]));
  const gutter = outerPadding + contentWidth + 10;
  let hasSkip = false;
  const edges = map.edges.flatMap((edge) => {
    const source = byId.get(edge.from);
    const target = byId.get(edge.to);
    if (!source || !target) return [];
    const related = edge.relation === "related";
    const [start, end] = source.rank <= target.rank ? [source, target] : [target, source];
    // Keep related edges distinct when they share endpoints with a prerequisite.
    const side = start.x <= end.x ? 1 : -1;
    const x = (position: Position) => position.x + mindMapNodeWidth / 2;
    const sx = x(start) + (related ? side * 20 : 0);
    const tx = x(end) - (related ? side * 20 : 0);
    const ty = end.y - 4;
    const sy = start.y + mindMapNodeHeight;
    let path: string;
    if (start.rank === end.rank) {
      // Same-layer associations arc above nodes rather than passing through adjacent labels.
      path = `M ${sx} ${start.y} V ${start.y - 7} H ${tx} V ${end.y}`;
    } else if (end.rank - start.rank === 1) {
      const mid = (sy + ty) / 2;
      path = `M ${sx} ${sy} C ${sx} ${mid}, ${tx} ${mid}, ${tx} ${ty}`;
    } else {
      hasSkip = true;
      path = `M ${sx} ${sy} V ${sy + 11} H ${gutter} V ${ty - 11} H ${tx} V ${ty}`;
    }
    return [{ ...edge, related, path }];
  });
  return {
    width: contentWidth + outerPadding * 2 + (hasSkip ? 10 : 0),
    height: Math.max(1, rows.length) * rowStep - (rowStep - mindMapNodeHeight) + outerPadding * 2,
    nodes,
    edges,
  };
}

export function tutorMindMapMasteryColor(level: number) {
  return level >= 4
    ? "success"
    : level >= 2
      ? "accent"
      : level === 1
        ? "warning"
        : "muted-foreground";
}
