import { expect, it } from "vitest";
import {
  isTopicPlaceholder,
  summarizedTopicTitle,
  untitledHistoryTitle,
} from "../../../src/utils/topic-title";

const message = "Okay, couple of questions about how we decide what belongs to which topic";

it.each([
  ["a summary", "How messages get topics", message, "How messages get topics"],
  ["the whole message", message, message, undefined],
  ["the message cut short", "Okay, couple of questions about how we dec…", message, undefined],
  ["the same words restyled", "okay couple of QUESTIONS about how", message, undefined],
  ["nothing", "  ", message, undefined],
  ["the placeholder", "Untitled topic", message, undefined],
  // A few words can be both the message and a fair title for it.
  ["a short message", "Release timing", "Release timing", "Release timing"],
  [
    "a long run without spaces",
    "リリースノートの公開時期と担当者について教えてください今週",
    "リリースノートの公開時期と担当者について教えてください今週中に",
    undefined,
  ],
])("accepts or refuses %s as a topic title", (_, title, text, expected) => {
  expect(summarizedTopicTitle(title, text)).toBe(expected);
});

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
