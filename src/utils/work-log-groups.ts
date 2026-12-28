import type { UiPart } from "../contracts/conversations/session-contract";

export function isWorkLogPart(part: UiPart): boolean {
  return (
    (part.kind === "tool" && !part.artifactId && !part.interview && !part.messageReference) ||
    part.kind === "reasoning" ||
    (part.kind === "command" && part.origin === "compacted")
  );
}

export function isCompactedWorkLogPart(part: UiPart): boolean {
  return isWorkLogPart(part) && "origin" in part && part.origin === "compacted";
}

/** `row` names the background work that the group is in. */
export function workLogGroupKey(index: number, row?: string): string {
  return row === undefined ? `activity-${index}` : `${row}:activity-${index}`;
}

/** A key without a row says a position, which another group can take when the transcript changes. */
export const isPositionalGroupKey = (key: string) => key.startsWith("activity-");

/** Stable work-log group keys based on transcript order, independent of live part IDs. */
export function workLogGroupKeys(parts: readonly UiPart[]): string[] {
  const keys: string[] = [];
  let groupOrigin: "compacted" | "current" | undefined;
  for (const part of parts) {
    if (isWorkLogPart(part)) {
      const origin = isCompactedWorkLogPart(part) ? "compacted" : "current";
      if (origin !== groupOrigin) keys.push(workLogGroupKey(keys.length));
      groupOrigin = origin;
    } else groupOrigin = undefined;
  }
  return keys;
}
