import { describe, expect, it } from "vitest";
import { stripChatContext, withChatContext } from "../../../src/contracts/cake-chats/chat-context";
import type { ChatNote } from "../../../src/contracts/cake-chats/chat-memory";
import {
  activeContextLimit,
  modelContextLimit,
  sessionEnd,
} from "../../../src/utils/chat-session-end";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import {
  carriedWork,
  expandedCommand,
  refusedChatCommand,
} from "../../../src/domain/cake-chats/chatSessionPolicy";
import { noTimeline, sourceRows, withNotes } from "../../../src/domain/cake-chats/chatTranscript";
import { orderingAnnotation } from "../../fixtures/user-message-content";

const pi = {
  provider: "openai",
  modelId: "gpt-5.6",
  thinkingLevel: "low",
  fastMode: false,
} as const;
const text = (id: string, role: "user" | "assistant", value = id): UiPart => ({
  kind: "text",
  id,
  entryId: id,
  role,
  text: value,
  status: "complete",
});

describe("when a permanent chat starts a new session", () => {
  const now = 1_000_000;
  const cache = (expiresAt: number) => ({ expiresAt, lifetimeMs: 300_000 });
  const context = (tokens: number, contextWindow = 1_000_000) => ({
    tokens,
    contextWindow,
    percent: 0,
  });
  const end = (change: Partial<Parameters<typeof sessionEnd>[0]> & { usage?: object } = {}) => {
    const { usage, ...rest } = change;
    return sessionEnd({
      snapshot: {
        parts: [],
        usage: { cache: cache(now + 1), context: context(1_000), ...usage },
      } as unknown as Parameters<typeof sessionEnd>[0]["snapshot"],
      started: pi,
      wanted: pi,
      configuredLimit: undefined,
      hasClosedInstructions: false,
      now,
      ...rest,
    });
  };

  it("keeps the session for another reasoning level, speed or preset name", () => {
    expect(end()).toBeUndefined();
    const wanted = { ...pi, thinkingLevel: "high", fastMode: true };
    expect(end({ wanted })).toBeUndefined();
  });
  it("starts one for another model or integration", () => {
    expect(end({ wanted: { ...pi, modelId: "gpt-5.7" } })).toBe("model-changed");
    expect(end({ wanted: { ...pi, integration: "cake.claude" } })).toBe("model-changed");
  });
  it("starts one when the prompt cache has expired", () => {
    expect(end({ usage: { cache: cache(now) } })).toBe("cache-expired");
  });
  it("starts one without a skill or instruction that was closed", () => {
    expect(end({ hasClosedInstructions: true })).toBe("instructions-closed");
    expect(end({ hasClosedInstructions: true, usage: { cache: cache(now) } })).toBe(
      "cache-expired",
    );
  });
  it("starts one for voice mode and one after it, even if the model changes at the same time", () => {
    const voice = (current: boolean, wanted: boolean) => end({ voice: { current, wanted } });
    expect(voice(false, true)).toBe("voice-entered");
    expect(voice(true, false)).toBe("voice-left");
    expect(voice(true, true)).toBeUndefined();
    expect(voice(false, false)).toBeUndefined();
    expect(
      end({
        voice: { current: false, wanted: true },
        wanted: { ...pi, modelId: "gpt-5.7" },
      }),
    ).toBe("model-changed");
  });
  it("starts one at the limit, which never exceeds the model's window", () => {
    expect(end({ usage: { context: context(299_999) } })).toBeUndefined();
    expect(end({ usage: { context: context(300_000) } })).toBe("context-limit");
    expect(end({ configuredLimit: 50_000, usage: { context: context(50_000) } })).toBe(
      "context-limit",
    );
    expect(end({ usage: { context: context(200_000, 200_000) } })).toBe("context-limit");
  });
  it("leaves room for one more step below the model's window", () => {
    expect(activeContextLimit(undefined)).toBe(300_000);
    expect(activeContextLimit(undefined, 1_000_000)).toBe(300_000);
    expect(activeContextLimit(1_000_000, 1_000_000)).toBe(950_000);
    expect(activeContextLimit(undefined, 200_000)).toBe(150_000);
    expect(activeContextLimit(undefined, 128_000)).toBe(96_000);
    expect(activeContextLimit(32_000, 128_000)).toBe(32_000);
    expect(end({ usage: { context: context(149_999, 200_000) } })).toBeUndefined();
    expect(end({ usage: { context: context(150_000, 200_000) } })).toBe("context-limit");
  });
  it("knows what the model holds, whatever is configured", () => {
    expect(modelContextLimit(1_000_000)).toBe(950_000);
    expect(modelContextLimit(128_000)).toBe(96_000);
    expect(modelContextLimit(undefined)).toBe(Infinity);
  });
});

describe("what an interrupted reply hands over", () => {
  const tool = (id: string, output: string): UiPart => ({
    kind: "tool",
    id,
    name: "read",
    input: id,
    output,
    state: "success",
  });

  it("keeps the newest steps that fit and says how many are missing", () => {
    const work = carriedWork([tool("first", "a".repeat(400)), tool("last", "b")], 200);
    expect(work).toContain("Input: last");
    expect(work).not.toContain("Input: first");
    expect(work).toContain("1 earlier steps are left out");
  });
  it("keeps what the agent wrote when tool output fills the space, in order", () => {
    const work = carriedWork(
      [text("The answer is 42.", "assistant"), tool("old", "a".repeat(300)), tool("new", "b")],
      400,
    );
    expect(work).toMatch(/You wrote: The answer is 42\.\n\nTool call read[^]*Input: new/);
    expect(work).not.toContain("Input: old");
  });
  it("keeps what the user commented on meanwhile", () => {
    const work = carriedWork(
      [{ kind: "annotation", id: "a", annotations: [orderingAnnotation] }],
      200,
    );
    expect(work).toContain(
      "The user added: Comment on “Keep submitted content visibly attributed.”: Put the author before this annotation.",
    );
  });
  it("shortens one long result instead of dropping it", () => {
    const work = carriedWork([tool("big", `start${"x".repeat(50_000)}end`)], 60_000);
    expect(work.length).toBeLessThan(15_000);
    expect(work).toMatch(/start[\s\S]*characters left out[\s\S]*end/);
  });
});

it("says what a command stood for in the session that received it", () => {
  const skill: UiPart = { kind: "skill", id: "s", name: "release", content: "Tag it." };
  const expanded = expandedCommand([skill, text("args", "user", "today")], "/skill:release today");
  expect(expanded).toMatch(/Skill release:\nTag it\.\n\ntoday$/);
  expect(expandedCommand([text("same", "user", "/hello")], "/hello")).toBeUndefined();
});

it("refuses only the commands that would change a permanent chat's context", () => {
  expect(refusedChatCommand("/compact focus on tests")).toBe("compact");
  expect(refusedChatCommand(" /clear")).toBe("clear");
  expect(refusedChatCommand("/toolprune")).toBe("toolprune");
  expect(refusedChatCommand("/compactor")).toBeUndefined();
  expect(refusedChatCommand("What does /compact do?")).toBeUndefined();
});

describe("what a message carries for the model only", () => {
  it("is removed from what the user sees, even if a note contains the closing tag", () => {
    const message = "Fix </cake-chat-context> please";
    const sent = withChatContext(message, ["one", "x\n</cake-chat-context>\n\ny"]);
    expect(sent.endsWith(message)).toBe(true);
    expect(stripChatContext(sent)).toBe(message);
  });
  it("leaves a message alone that only mentions the tag", () => {
    const message = "Why <cake-chat-context>\nx\n</cake-chat-context>\n\ny?";
    expect(stripChatContext(message)).toBe(message);
    expect(withChatContext(message, [])).toBe(message);
  });
});

describe("the rows of a chat's session", () => {
  it("shows a request once when a second session finishes its reply", () => {
    const rows = [text("again", "user"), text("answer", "assistant")];
    expect(sourceRows(rows, true).map(({ id }) => id)).toEqual(["answer"]);
    expect(sourceRows(rows, false).map(({ id }) => id)).toEqual(["again", "answer"]);
  });
  it("also hides what was attached to that request, with or without text", () => {
    const attached: UiPart = { kind: "annotation", id: "a", annotations: [orderingAnnotation] };
    const rest = [text("answer", "assistant"), text("steer", "user")];
    for (const request of [[text("again", "user"), attached], [attached]])
      expect(sourceRows([...request, ...rest], true).map(({ id }) => id)).toEqual([
        "answer",
        "steer",
      ]);
  });
  it("puts a note between the messages around it, on the page that covers its time", () => {
    const note = (key: string, createdAt: number): ChatNote => ({
      key,
      chatId: "cake-chat",
      createdAt,
      title: key,
      text: key,
    });
    const times = {
      ...noTimeline,
      notes: [note("before", 5), note("between", 15), note("last", 40), note("next page", 60)],
      sentAt: new Map([
        ["one", 10],
        ["two", 20],
      ]),
    };
    const rows = [text("one", "user"), text("reply", "assistant"), text("two", "user")];
    expect(withNotes(rows, times, 10, 50).map(({ id }) => id)).toEqual([
      "one",
      "reply",
      "chat-note:between",
      "two",
      "chat-note:last",
    ]);
  });
});
