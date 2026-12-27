import { expect, it } from "vitest";
import type { Options } from "../../../src/integration-sdk";
import { lookupReminder, makeLookupReminder } from "../../../src/domain/cake-chats/lookupReminder";

const text = "x".repeat(60_000);
const count = (command: string, input: Options = {}) =>
  makeLookupReminder().count({ text, cakeCall: { command, input } });

it("counts what Cake's own tool looks up, but not what other agents answer", () => {
  expect(count("sessions.read")).toBe(lookupReminder);
  expect(count("messages.read", { ref: "cake://session/a?message=b" })).toBe(lookupReminder);
  expect(count("messages.read", { ref: "cake://subagent/a/b?message=c" })).toBeUndefined();
  expect(count("memory.recall", { question: "Why?" })).toBeUndefined();
  expect(count("subagents.wait")).toBeUndefined();
});
