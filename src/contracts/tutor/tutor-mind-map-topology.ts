import type { TutorMindMapInput } from "./tutor-mind-map";

/** Prerequisites point from the foundation to the dependent concept. Related edges do not set rank. */
export function tutorMindMapRanks({ nodes, edges }: Pick<TutorMindMapInput, "nodes" | "edges">) {
  const byId = new Map<string, { incoming: number; outgoing: string[]; rank: number }>(
    nodes.map((node) => [node.id, { incoming: 0, outgoing: [], rank: 0 }]),
  );
  if (byId.size !== nodes.length) throw new Error("Concept IDs must be unique");
  const seen = new Set<string>();
  for (const { from, to, relation } of edges) {
    const source = byId.get(from);
    const target = byId.get(to);
    if (!source || !target) throw new Error("Each connection must reference two map concepts");
    if (from === to) throw new Error("A concept cannot connect to itself");
    const related = relation === "related";
    const key = JSON.stringify([related, ...(related && to < from ? [to, from] : [from, to])]);
    if (seen.has(key)) throw new Error("Concept connections must be unique");
    seen.add(key);
    if (!related) {
      source.outgoing.push(to);
      target.incoming += 1;
    }
  }

  const queue = [...byId.values()].filter((node) => node.incoming === 0);
  for (const source of queue) {
    for (const id of source.outgoing) {
      const target = byId.get(id);
      if (!target) continue;
      target.rank = Math.max(target.rank, source.rank + 1);
      target.incoming -= 1;
      if (!target.incoming) queue.push(target);
    }
  }
  if (queue.length !== nodes.length) throw new Error("Prerequisites cannot form a cycle");
  return new Map([...byId].map(([id, node]) => [id, node.rank]));
}
