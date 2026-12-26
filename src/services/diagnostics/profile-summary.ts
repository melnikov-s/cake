/** The parts of V8's profiles that both Node's inspector and Chromium's debugger return. */
export interface CallFrame {
  readonly functionName: string;
  readonly url: string;
  readonly lineNumber: number;
  readonly columnNumber: number;
}
export interface CpuProfile {
  readonly nodes: ReadonlyArray<{
    readonly id: number;
    readonly callFrame: CallFrame;
    readonly children?: readonly number[];
  }>;
  readonly samples?: readonly number[];
  readonly timeDeltas?: readonly number[];
}
export interface AllocationNode {
  readonly callFrame: CallFrame;
  readonly selfSize: number;
  readonly children: readonly AllocationNode[];
}

const SHOWN_FUNCTIONS = 8;
const SHOWN_CALLERS = 5;
/** V8's own entries, which are not functions. */
const IDLE = "(idle)";
const ROOT = "(root)";

/** A code location without the user's directories: the end of the path, line and column. */
export function codeLocation({ functionName, url, lineNumber, columnNumber }: CallFrame) {
  const name = (functionName || "anonymous").slice(0, 100);
  if (!url) return name;
  // Query strings and data URLs can hold content.
  const file = url.startsWith("data:")
    ? "inline"
    : url
        .replace(/[?#].*$/s, "")
        .split("/")
        .slice(-2)
        .join("/")
        .slice(-120);
  return `${name} (${file}:${lineNumber + 1}:${columnNumber + 1})`;
}

interface Weighted {
  readonly frame: CallFrame;
  readonly weight: number;
  readonly callers: readonly CallFrame[];
}

/** The heaviest functions, each with the callers of its heaviest use. */
function heaviest(entries: readonly Weighted[]) {
  const functions = new Map<string, { weight: number; largest: Weighted }>();
  for (const entry of entries) {
    const code = codeLocation(entry.frame);
    const known = functions.get(code);
    if (!known) functions.set(code, { weight: entry.weight, largest: entry });
    else {
      known.weight += entry.weight;
      if (entry.weight > known.largest.weight) known.largest = entry;
    }
  }
  return [...functions]
    .sort(([, a], [, b]) => b.weight - a.weight)
    .slice(0, SHOWN_FUNCTIONS)
    .map(([code, { weight, largest }]) => ({
      code,
      weight,
      calledBy: largest.callers.slice(0, SHOWN_CALLERS).map(codeLocation),
    }));
}

/** Names the code that kept a JavaScript thread busy. */
export function summarizeCpuProfile({ nodes, samples = [], timeDeltas = [] }: CpuProfile) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parents = new Map(
    nodes.flatMap(({ id, children = [] }) => children.map((child) => [child, id] as const)),
  );
  const times = new Map<number, number>();
  let total = 0;
  for (const [index, id] of samples.entries()) {
    const delta = Math.max(0, timeDeltas[index] ?? 0);
    times.set(id, (times.get(id) ?? 0) + delta);
    total += delta;
  }
  const entries: Weighted[] = [];
  let idle = 0;
  for (const [id, weight] of times) {
    const frame = byId.get(id)?.callFrame;
    if (!frame) continue;
    if (frame.functionName === IDLE) {
      idle += weight;
      continue;
    }
    const callers: CallFrame[] = [];
    let parent = parents.get(id);
    while (parent !== undefined && callers.length < SHOWN_CALLERS) {
      const caller = byId.get(parent)?.callFrame;
      if (caller && caller.functionName !== ROOT) callers.push(caller);
      parent = parents.get(parent);
    }
    entries.push({ frame, weight, callers });
  }
  const percent = (part: number) => (total > 0 ? Math.round((part / total) * 100) : 0);
  return {
    busyPercent: percent(total - idle),
    functions: heaviest(entries)
      .map(({ weight, ...entry }) => ({ percent: percent(weight), ...entry }))
      .filter((entry) => entry.percent > 0),
  };
}

/** Names the code whose allocations were still in use at the end, which is what a leak keeps. */
export function summarizeAllocations(head: AllocationNode) {
  const entries: Weighted[] = [];
  const visit = (node: AllocationNode, callers: readonly CallFrame[]) => {
    if (node.selfSize > 0) entries.push({ frame: node.callFrame, weight: node.selfSize, callers });
    const next =
      node.callFrame.functionName === ROOT
        ? callers
        : [node.callFrame, ...callers].slice(0, SHOWN_CALLERS);
    for (const child of node.children) visit(child, next);
  };
  visit(head, []);
  return heaviest(entries).map(({ weight, ...entry }) => ({
    keptBytes: Math.round(weight),
    ...entry,
  }));
}
