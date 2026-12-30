export interface ActivityCounts {
  readonly working: number;
  /** Background jobs that still wait for their turn. */
  readonly queued: number;
  readonly messages: number;
  readonly scheduled: number;
}

/** Work takes precedence over the queue, but schedules always have their own count. */
export function activitySummary({ working, queued, messages, scheduled }: ActivityCounts) {
  const messageNoun = messages === 1 ? "message" : "messages";
  const waiting = [
    { count: queued, noun: "queued", icon: "waiting" as const },
    { count: messages, noun: messageNoun, icon: "messages" as const },
  ].filter(({ count }) => count > 0);
  const [first, ...others] = waiting;
  const primary = working
    ? { count: working, noun: "working", icon: "working" as const }
    : others.length
      ? { count: queued + messages, noun: "waiting", icon: "waiting" as const }
      : first;
  if (!primary && !scheduled) return undefined;
  const parts = [
    working && `${working} working`,
    ...waiting.map(({ count, noun }) => `${count} ${noun}`),
  ]
    .filter(Boolean)
    .join(", ");
  const activity = primary?.noun === "waiting" ? `${primary.count} waiting: ${parts}` : parts;
  const name = [activity, scheduled && `${scheduled} scheduled`].filter(Boolean).join(", ");
  return { primary, scheduled, name };
}
