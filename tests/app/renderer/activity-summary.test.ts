import { expect, it } from "vitest";
import { activitySummary } from "../../../src/renderer/lib/activity-summary";

const nothing = { working: 0, queued: 0, messages: 0, scheduled: 0 };

it("always counts schedules separately from work and queued messages", () => {
  const says = (counts: Partial<typeof nothing>) => {
    const summary = activitySummary({ ...nothing, ...counts });
    if (!summary) return undefined;
    const { primary, scheduled, name } = summary;
    return [primary && `${primary.count} ${primary.noun}`, scheduled, name];
  };
  expect(says({})).toBeUndefined();
  expect(says({ working: 12 })).toEqual(["12 working", 0, "12 working"]);
  expect(says({ working: 6, messages: 2, scheduled: 1 })).toEqual([
    "6 working",
    1,
    "6 working, 2 messages, 1 scheduled",
  ]);
  expect(says({ messages: 1 })).toEqual(["1 message", 0, "1 message"]);
  expect(says({ messages: 2 })).toEqual(["2 messages", 0, "2 messages"]);
  expect(says({ scheduled: 1 })).toEqual([undefined, 1, "1 scheduled"]);
  expect(says({ queued: 3 })).toEqual(["3 queued", 0, "3 queued"]);
  expect(says({ messages: 2, scheduled: 1 })).toEqual(["2 messages", 1, "2 messages, 1 scheduled"]);
  expect(says({ queued: 1, messages: 2, scheduled: 4 })).toEqual([
    "3 waiting",
    4,
    "3 waiting: 1 queued, 2 messages, 4 scheduled",
  ]);
});
