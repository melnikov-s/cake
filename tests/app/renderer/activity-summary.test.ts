import { expect, it } from "vitest";
import { activitySummary } from "../../../src/renderer/lib/activity-summary";

const nothing = { working: 0, queued: 0, messages: 0, scheduled: 0 };

it("says how much works, and what waits only while nothing works", () => {
  const says = (counts: Partial<typeof nothing>) => {
    const summary = activitySummary({ ...nothing, ...counts });
    return summary && [`${summary.count} ${summary.noun}`, summary.name];
  };
  expect(says({})).toBeUndefined();
  expect(says({ working: 12 })).toEqual(["12 working", "12 working"]);
  expect(says({ working: 6, messages: 2, scheduled: 1 })).toEqual([
    "6 working",
    "6 working, 2 messages, 1 scheduled",
  ]);
  expect(says({ messages: 1 })).toEqual(["1 message", "1 message"]);
  expect(says({ messages: 2 })).toEqual(["2 messages", "2 messages"]);
  expect(says({ scheduled: 1 })).toEqual(["1 scheduled", "1 scheduled"]);
  expect(says({ queued: 3 })).toEqual(["3 queued", "3 queued"]);
  expect(says({ messages: 2, scheduled: 1 })).toEqual([
    "3 waiting",
    "3 waiting: 2 messages, 1 scheduled",
  ]);
});
