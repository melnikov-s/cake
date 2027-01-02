import { expect, it } from "vitest";
import { activitySummary } from "../../../src/renderer/lib/activity-summary";

const nothing = { sessions: 0, subagents: 0, jobs: 0, queued: 0, messages: 0, scheduled: 0 };

it("counts what works by kind, and everything that waits on its own", () => {
  const says = (counts: Partial<typeof nothing>) => {
    const summary = activitySummary({ ...nothing, ...counts });
    return summary && [summary.working, summary.name, summary.byKind];
  };
  expect(says({})).toBeUndefined();
  expect(says({ sessions: 12 })).toEqual([12, "12 working", "12 sessions"]);
  expect(says({ sessions: 2, subagents: 1, jobs: 1 })).toEqual([
    4,
    "4 working",
    "2 sessions, 1 subagent, 1 background job",
  ]);
  expect(says({ subagents: 6, messages: 2, scheduled: 1 })).toEqual([
    6,
    "6 working, 2 messages, 1 scheduled",
    "6 subagents",
  ]);
  expect(says({ messages: 1 })).toEqual([0, "1 message", ""]);
  expect(says({ queued: 1, messages: 2, scheduled: 4 })).toEqual([
    0,
    "1 queued, 2 messages, 4 scheduled",
    "",
  ]);
});
