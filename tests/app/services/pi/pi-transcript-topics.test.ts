import { type ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type UserMessage,
} from "@earendil-works/pi-ai";
import { getBuiltinModel } from "@earendil-works/pi-ai/providers/all";
import { describe, expect, it } from "vitest";
import {
  installPiTranscriptTopics,
  piTranscriptTopicTitles,
} from "../../../../src/services/pi/runtime/pi-transcript-topics";
import { projectSessionEntries } from "../../../../src/services/pi/runtime/session-projection";

function reply(
  text: string,
  stopReason: AssistantMessage["stopReason"] = "stop",
): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    stopReason,
    api: "openai-completions",
    provider: "openai",
    model: "test",
    timestamp: 4,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

function setup() {
  const model = getBuiltinModel("openai", "gpt-4.1");
  if (!model) throw new Error("Missing fixture model");
  const session = SessionManager.inMemory("/project");
  const run = new AbortController();
  const calls: Parameters<ModelRuntime["streamSimple"]>[] = [];
  let source = createAssistantMessageEventStream();
  const runtime: Pick<ModelRuntime, "streamSimple"> = {
    streamSimple(...args) {
      calls.push(args);
      return (source = createAssistantMessageEventStream());
    },
  };
  const topics = installPiTranscriptTopics(runtime, session, () => run.signal);
  const append = (message: UserMessage, automatic = false) => {
    topics.consume(message, automatic ? { _tag: "SubagentCompletion", details: {} } : undefined);
    return session.appendMessage(message);
  };
  const request = (signal = run.signal) => {
    const context = structuredClone(session.buildSessionContext().messages);
    const stream = runtime.streamSimple(
      model,
      {
        messages: context.filter(
          (message) =>
            message.role === "user" ||
            message.role === "assistant" ||
            message.role === "system" ||
            message.role === "toolResult",
        ),
      },
      { signal },
    );
    const last = calls.at(-1)?.[1].messages.at(-1);
    const turnId =
      last?.role === "user" && typeof last.content === "string"
        ? /cake-turn id="([^"]+)"/.exec(last.content)?.[1]
        : undefined;
    return { stream, source, turnId };
  };
  return { append, session, request, run, topics };
}

const envelope = (turnId: string | undefined, topicTitle: string) =>
  `<cake-todo>${JSON.stringify({ turnId, todoId: "1b3ac420-2854-4fae-a465-21ccc07769a2", newTopic: true, topicTitle })}</cake-todo>`;

describe("Pi topic-only replies", () => {
  it("streams ordinary prose and persists presentation metadata on the original input only", async () => {
    const { append, session, request } = setup();
    const input = { role: "user", content: "The topic prompt", timestamp: 1 } as const;
    const inputId = append(input);
    const { stream, source, turnId } = request();
    expect(turnId).toMatch(/^[0-9a-f-]{36}$/);
    const reading = stream[Symbol.asyncIterator]();
    const prefix = envelope(turnId, "A descriptive label");
    source.push({
      type: "text_delta",
      contentIndex: 0,
      delta: "<cake-to",
      partial: reply("<cake-to"),
    });
    expect((await reading.next()).value).toMatchObject({ type: "text_delta", delta: "" });
    source.push({
      type: "text_delta",
      contentIndex: 0,
      delta: prefix.slice(8) + "Visible",
      partial: reply(prefix + "Visible"),
    });
    expect((await reading.next()).value).toMatchObject({ type: "text_delta", delta: "Visible" });
    expect(piTranscriptTopicTitles(session.getBranch()).size).toBe(0);
    source.push({ type: "done", reason: "stop", message: reply(prefix + "Visible") });
    await reading.next();
    session.appendMessage(await stream.result());
    const parts = projectSessionEntries(session.getBranch());
    expect(parts.filter((part) => part.kind === "text")).toMatchObject([
      {
        role: "user",
        text: "The topic prompt",
        entryId: inputId,
        topicTitle: "A descriptive label",
      },
      { role: "assistant", text: "Visible" },
    ]);
    expect(session.getEntries().find((entry) => entry.id === inputId)).toMatchObject({
      message: input,
    });
    expect(JSON.stringify(session.getEntries())).not.toMatch(/cake-turn|cake-todo|1b3ac420/);
  });

  it("does not label background runs, tool-only replies, duplicate decisions or cancelled replies", async () => {
    const { append, session, request, run, topics } = setup();
    append({ role: "user", content: "Worker report", timestamp: 1 }, true);
    expect(request().turnId).toBeUndefined();
    append({ role: "user", content: "A new subject", timestamp: 2 });
    expect(request(new AbortController().signal).turnId).toBeUndefined();
    const tool = request();
    expect(tool.turnId).toBeDefined();
    tool.source.push({
      type: "done",
      reason: "toolUse",
      message: reply(envelope(tool.turnId, "Tool noise"), "toolUse"),
    });
    await tool.stream.result();
    const next = request();
    expect(next.turnId).toBe(tool.turnId);
    next.source.push({
      type: "done",
      reason: "stop",
      message: reply(
        envelope(next.turnId, "Duplicate") + envelope(next.turnId, "Ambiguous") + "Prose",
      ),
    });
    await next.stream.result();
    expect(request().turnId).toBeUndefined();
    topics.settled();
    append({ role: "user", content: "Never gets an answer", timestamp: 3 });
    const canceled = request();
    expect(canceled.turnId).toBeDefined();
    run.abort();
    canceled.source.push({
      type: "done",
      reason: "stop",
      message: reply(envelope(canceled.turnId, "Stale reply") + "Prose"),
    });
    await canceled.stream.result();
    expect(piTranscriptTopicTitles(session.getBranch()).size).toBe(0);
  });
});
