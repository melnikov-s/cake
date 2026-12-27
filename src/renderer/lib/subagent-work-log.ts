import { Option, Schema } from "effect";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { toolOperationName } from "../../utils/cake-tool";
import { knownIds } from "../../contracts/project-sessions/session-reference";
import { SubagentHandle } from "../../utils/subagent-runs";

type ToolPart = Extract<UiPart, { kind: "tool" }>;

interface SubagentWorkLogItem {
  kind: "subagent-work-log";
  id: string;
  handleId: string;
  parts: ToolPart[];
  start?: ToolPart;
  latest: ToolPart;
}

export type WorkLogItem = UiPart | SubagentWorkLogItem;

const handleProjectionSchema = Schema.Struct({
  handleId: SubagentHandle,
});
const gatewayInputSchema = Schema.Struct({ input: Schema.Unknown });

function handleId(value: string | undefined) {
  if (!value) return undefined;
  try {
    const raw: unknown = JSON.parse(value);
    const gateway = Schema.decodeUnknownOption(gatewayInputSchema)(raw);
    const parsed = Schema.decodeUnknownOption(handleProjectionSchema)(
      Option.isSome(gateway) ? gateway.value.input : raw,
    );
    return Option.isSome(parsed) ? parsed.value.handleId : undefined;
  } catch {
    return undefined;
  }
}

function subagentHandle(part: ToolPart) {
  return handleId(part.output) ?? handleId(part.input);
}

const workLogOperations = new Set([
  "subagents.run",
  "subagents.start",
  "subagents.wait",
  "subagents.completion",
]);

/**
 * Projects every foreground run or background start and its later completion or
 * wait for a stable handle as one work-log item. Background items remain at the
 * start's transcript position while later protocol activity updates them.
 */
export function combineSubagentWorkLogParts(parts: UiPart[]): WorkLogItem[] {
  const items: WorkLogItem[] = [];
  const itemByHandle = new Map<string, number>();
  const handles = new Map(
    parts.flatMap((part) => {
      const handle =
        part.kind === "tool" && workLogOperations.has(toolOperationName(part) ?? "")
          ? subagentHandle(part)
          : undefined;
      return handle ? [[part, handle] as const] : [];
    }),
  );
  const fullHandle = knownIds(handles.values());

  for (const part of parts) {
    if (part.kind !== "tool") {
      items.push(part);
      continue;
    }
    const named = handles.get(part);
    if (!named) {
      items.push(part);
      continue;
    }
    const handle = fullHandle(named);
    const operation = toolOperationName(part);
    const existingIndex = itemByHandle.get(handle);
    const existing = existingIndex === undefined ? undefined : items[existingIndex];
    if (existingIndex !== undefined && existing?.kind === "subagent-work-log") {
      existing.parts.push(part);
      existing.latest = part;
      if (operation === "subagents.start") existing.start = part;
      continue;
    }
    const index =
      items.push({
        kind: "subagent-work-log",
        id: `subagent-${handle}`,
        handleId: handle,
        parts: [part],
        start: operation === "subagents.start" ? part : undefined,
        latest: part,
      }) - 1;
    itemByHandle.set(handle, index);
  }

  return items;
}
