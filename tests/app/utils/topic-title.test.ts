import { expect, it } from "vitest";
import { isTopicPlaceholder, untitledHistoryTitle } from "../../../src/utils/topic-title";

it("never lets a placeholder become a to-do's name", () => {
  for (const title of [
    "New message",
    "Untitled topic",
    untitledHistoryTitle(0),
    untitledHistoryTitle(undefined),
  ])
    expect(isTopicPlaceholder(title)).toBe(true);
  expect(isTopicPlaceholder("Untitled drafts are lost on reload")).toBe(false);
});
