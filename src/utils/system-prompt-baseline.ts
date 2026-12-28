interface Row {
  readonly id: string;
  readonly kind: string;
}

/** Only this namespace is synthetic; entry-/live-context- parts are chronological disclosures. */
export function isSystemPromptBaseline(part: Row): boolean {
  return part.kind === "context" && part.id.startsWith("runtime-system-prompt-");
}

/** Stable partition: never deduplicate or alter the instructions themselves. */
export function systemPromptBaselineFirst<T extends Row>(parts: readonly T[]): T[] {
  const baseline: T[] = [];
  const chronological: T[] = [];
  for (const part of parts) (isSystemPromptBaseline(part) ? baseline : chronological).push(part);
  return [...baseline, ...chronological];
}
