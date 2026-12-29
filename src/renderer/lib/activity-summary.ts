export interface ActivityCounts {
  readonly working: number;
  /** Background jobs that still wait for their turn. */
  readonly queued: number;
  readonly messages: number;
  readonly scheduled: number;
}

const counted = (count: number, noun: string) => (count ? [`${count} ${noun}`] : []);

/**
 * What the button for background activity says: how much works now or, while nothing does, what
 * waits. Its name says all of it. Undefined when there is nothing.
 */
export function activitySummary({ working, queued, messages, scheduled }: ActivityCounts) {
  const messageNoun = messages === 1 ? "message" : "messages";
  const waiting = [
    { count: queued, noun: "queued", icon: "waiting" as const },
    { count: messages, noun: messageNoun, icon: "messages" as const },
    { count: scheduled, noun: "scheduled", icon: "waiting" as const },
  ].filter(({ count }) => count > 0);
  const [first, ...others] = waiting;
  const shown = working
    ? { count: working, noun: "working", icon: "working" as const }
    : others.length
      ? { count: queued + messages + scheduled, noun: "waiting", icon: "waiting" as const }
      : first;
  if (!shown) return undefined;
  const parts = [
    ...counted(working, "working"),
    ...waiting.flatMap(({ count, noun }) => counted(count, noun)),
  ].join(", ");
  return { ...shown, name: shown.noun === "waiting" ? `${shown.count} waiting: ${parts}` : parts };
}
