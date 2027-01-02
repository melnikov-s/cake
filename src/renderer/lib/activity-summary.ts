export interface ActivityCounts {
  readonly sessions: number;
  readonly subagents: number;
  /** Background jobs that run. */
  readonly jobs: number;
  /** Background jobs that still wait for their turn. */
  readonly queued: number;
  readonly messages: number;
  readonly scheduled: number;
}

const counted = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** What works now in total and by kind, and what waits. Nothing without either. */
export function activitySummary({
  sessions,
  subagents,
  jobs,
  queued,
  messages,
  scheduled,
}: ActivityCounts) {
  const kinds = [
    { kind: "sessions" as const, count: sessions, text: counted(sessions, "session") },
    { kind: "subagents" as const, count: subagents, text: counted(subagents, "subagent") },
    { kind: "jobs" as const, count: jobs, text: counted(jobs, "background job") },
  ].filter(({ count }) => count > 0);
  const waiting = [
    { kind: "queued" as const, count: queued, noun: "queued" },
    { kind: "messages" as const, count: messages, noun: messages === 1 ? "message" : "messages" },
    { kind: "scheduled" as const, count: scheduled, noun: "scheduled" },
  ].filter(({ count }) => count > 0);
  const working = sessions + subagents + jobs;
  if (!working && !waiting.length) return undefined;
  const name = [
    ...(working ? [`${working} working`] : []),
    ...waiting.map(({ count, noun }) => `${count} ${noun}`),
  ].join(", ");
  return { working, kinds, waiting, name, byKind: kinds.map(({ text }) => text).join(", ") };
}
