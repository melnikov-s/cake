import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import {
  createCakeSessionRuntimeEventProjection,
  type RuntimeProjectionEvent,
} from "../../../../src/services/pi/runtime/cake-session-runtime-event-projection";
import { nestedAssistant } from "../../../fixtures/nested-tool-activity";
import { projectQueuedMessages } from "../../../../src/services/pi/runtime/queued-message-projection";

describe("Cake runtime streaming projection", () => {
  it("preserves accepted text at Stop, fences late provider/tool events, and resumes only explicitly", () => {
    vi.useFakeTimers();
    const events: RuntimeProjectionEvent[] = [];
    const session = {
      sessionManager: { getHeader: () => undefined },
      agent: { state: { tools: [] } },
      systemPrompt: "",
      getSteeringMessages: () => [],
      getFollowUpMessages: () => [],
      getSessionStats: () => ({ tokens: {}, cost: 0 }),
    } as unknown as AgentSession;
    const projection = createCakeSessionRuntimeEventProjection({
      session,
      sessionId: "session-1",
      emit: (event) => events.push(event),
      compactionQueuedMessages: () => [],
      isDisposed: () => false,
    });
    const update = (text: string) => ({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "text", text }] },
      assistantMessageEvent: { type: "text_delta", delta: text },
    });
    try {
      projection.projectEvent(update("Keep this") as never);
      projection.stop();
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "part-updated",
          part: expect.objectContaining({ text: "Keep this" }),
        }),
      );
      expect(events.at(-1)).toEqual({
        type: "streaming",
        sessionId: "session-1",
        streaming: false,
      });
      events.length = 0;
      projection.projectEvent(update("Late text") as never);
      projection.projectEvent({
        type: "tool_execution_end",
        toolCallId: "late",
        toolName: "bash",
        result: { content: [] },
      } as never);
      projection.projectEvent({
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Late final" }] },
      } as never);
      projection.projectEvent({ type: "agent_settled" } as never);
      projection.projectEvent({ type: "agent_start" } as never);
      vi.runAllTimers();
      expect(events).toEqual([]);
      projection.resume();
      projection.projectEvent({
        type: "message_start",
        message: { role: "assistant", content: [] },
      } as never);
      projection.projectEvent(update("New turn") as never);
      vi.advanceTimersByTime(50);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "part-updated",
          part: expect.objectContaining({ text: "New turn" }),
        }),
      );
    } finally {
      projection.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps interview requests out of artifact projection throughout live tool execution", () => {
    const events: RuntimeProjectionEvent[] = [];
    const session = {
      sessionManager: { getHeader: () => undefined },
      agent: { state: { tools: [] } },
      systemPrompt: "",
      getSteeringMessages: () => [],
      getFollowUpMessages: () => [],
      getSessionStats: () => ({ tokens: {}, cost: 0 }),
    } as unknown as AgentSession;
    const projection = createCakeSessionRuntimeEventProjection({
      session,
      sessionId: "session-1",
      emit: (event) => events.push(event),
      compactionQueuedMessages: () => [],
      isDisposed: () => false,
    });
    const args = {
      command: "interview.open",
      input: { request: { protocol: "cake.request/v1", id: "choice" } },
    };
    const call = { toolCallId: "call-1", toolName: "cake", args };
    try {
      projection.projectEvent({
        type: "message_update",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "call-1", name: "cake", arguments: args }],
        },
        assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta: "" },
      } as never);
      // Execution start flushes the streamed arguments before emitting the running tool.
      projection.projectEvent({ type: "tool_execution_start", ...call } as never);
      projection.projectEvent({
        type: "tool_execution_update",
        ...call,
        partialResult: { content: [] },
      } as never);
      projection.projectEvent({
        type: "tool_execution_end",
        ...call,
        result: {
          content: [],
          details: {
            command: "interview.open",
            result: { interviewId: "call-1", cancelled: false, value: {} },
          },
        },
        isError: false,
      } as never);
      const tools = events.flatMap((event) =>
        event.type === "part-updated" && event.part.kind === "tool" ? [event.part] : [],
      );
      expect(tools.map((part) => part.state)).toEqual(["running", "running", "running", "success"]);
      for (const part of tools) {
        expect(part.command).toBe("interview.open");
        expect(part.artifactId).toBeUndefined();
      }
    } finally {
      projection.dispose();
    }
  });

  it("coalesces superseding full-message updates before crossing the runtime boundary", () => {
    vi.useFakeTimers();
    const events: RuntimeProjectionEvent[] = [];
    const session = {
      sessionManager: { getHeader: () => undefined },
      agent: { state: { tools: [] } },
      systemPrompt: "",
      getSteeringMessages: () => [],
      getFollowUpMessages: () => [],
      getSessionStats: () => ({ tokens: {}, cost: 0 }),
    } as unknown as AgentSession;
    const projection = createCakeSessionRuntimeEventProjection({
      session,
      sessionId: "session-1",
      emit: (event) => events.push(event),
      compactionQueuedMessages: () => [],
      isDisposed: () => false,
    });
    const assistant = (text: string) => ({
      role: "assistant" as const,
      content: [{ type: "text" as const, text }],
    });

    try {
      projection.projectEvent({
        type: "message_start",
        message: assistant(""),
      } as never);
      for (let index = 1; index <= 1_000; index += 1)
        projection.projectEvent({
          type: "message_update",
          message: assistant(`partial-${index}`),
          assistantMessageEvent: { type: "text_delta", delta: String(index) },
        } as never);

      expect(events.filter((event) => event.type === "part-updated")).toEqual([]);
      const snapshotParts = projection.streamingParts();
      expect(snapshotParts).toEqual([
        expect.objectContaining({ text: "partial-1000", status: "streaming" }),
      ]);
      vi.advanceTimersByTime(50);
      expect(events.filter((event) => event.type === "part-updated")).toEqual(
        snapshotParts.map((part) => ({ type: "part-updated", sessionId: "session-1", part })),
      );
      expect(events.filter((event) => event.type === "part-updated")).toEqual([
        expect.objectContaining({
          part: expect.objectContaining({ text: "partial-1000", status: "streaming" }),
        }),
      ]);
    } finally {
      projection.dispose();
      vi.useRealTimers();
    }
  });

  it("publishes only changed assistant siblings, with full reconnect content and retry removal", () => {
    vi.useFakeTimers();
    const events: RuntimeProjectionEvent[] = [];
    const session = {
      sessionManager: { getHeader: () => undefined },
      agent: { state: { tools: [] } },
      systemPrompt: "",
      getSteeringMessages: () => [],
      getFollowUpMessages: () => [],
      getSessionStats: () => ({ tokens: {}, cost: 0 }),
    } as unknown as AgentSession;
    const projection = createCakeSessionRuntimeEventProjection({
      session,
      sessionId: "session-1",
      emit: (event) => events.push(event),
      compactionQueuedMessages: () => [],
      isDisposed: () => false,
    });
    const reasoning = { type: "thinking" as const, thinking: "r".repeat(1024) };
    const message = (text: string) => ({
      ...nestedAssistant,
      content: [reasoning, { type: "text" as const, text }],
      stopReason: "stop" as const,
    });
    const parts = () =>
      events.flatMap((event) => (event.type === "part-updated" ? [event.part] : []));
    try {
      projection.projectEvent({ type: "message_start", message: message("") });
      projection.projectEvent({
        type: "message_update",
        message: message(""),
        assistantMessageEvent: {
          type: "thinking_delta",
          contentIndex: 0,
          delta: reasoning.thinking,
          partial: message(""),
        },
      });
      vi.advanceTimersByTime(50);
      expect(parts()).toEqual([
        expect.objectContaining({ kind: "reasoning", status: "streaming" }),
      ]);
      events.length = 0;
      const update = (text: string) =>
        projection.projectEvent({
          type: "message_update",
          message: message(text),
          assistantMessageEvent: {
            type: "text_delta",
            contentIndex: 1,
            delta: text,
            partial: message(text),
          },
        });
      for (let frame = 1; frame <= 64; frame++) {
        update("t".repeat(frame * 256));
        vi.advanceTimersByTime(50);
      }
      expect(parts()).toHaveLength(65);
      expect(parts().filter((part) => part.kind === "reasoning")).toEqual([
        expect.objectContaining({ kind: "reasoning", status: "complete" }),
      ]);
      update("t".repeat(64 * 256));
      const reconnect = projection.streamingParts();
      expect(reconnect).toEqual([parts()[0], parts().at(-1)]);
      vi.advanceTimersByTime(50);
      expect(parts()).toHaveLength(65);
      projection.projectEvent({ type: "message_end", message: message("final response") });
      expect(parts().slice(65)).toEqual([
        expect.objectContaining({
          kind: "reasoning",
          status: "complete",
          response: expect.objectContaining({ requestedAt: nestedAssistant.timestamp }),
        }),
        expect.objectContaining({ kind: "text", status: "complete", text: "final response" }),
      ]);
      projection.projectEvent({
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 2,
        delayMs: 100,
        errorMessage: "retry",
      });
      expect(
        events.flatMap((event) => (event.type === "part-removed" ? [event.partId] : [])),
      ).toEqual(reconnect.map((part) => part.id));
      projection.projectEvent({ type: "message_start", message: message("") });
      update("new attempt");
      vi.advanceTimersByTime(50);
      expect(parts().at(-2)).toMatchObject({ kind: "reasoning", text: reasoning.thinking });
      expect(parts().at(-1)).toMatchObject({ kind: "text", text: "new attempt" });
    } finally {
      projection.dispose();
      vi.useRealTimers();
    }
  });

  it.each([
    { name: "returns to the broadcast value", snapshotLimit: 10, nextLimit: 1, broadcasts: 1 },
    { name: "keeps the pending snapshot value", snapshotLimit: 10, nextLimit: 10, broadcasts: 1 },
    { name: "agrees with the broadcast value", snapshotLimit: 1, nextLimit: 1, broadcasts: 0 },
  ])("reconciles continuous and reconnected observers when progress $name", (scenario) => {
    vi.useFakeTimers();
    const continuous = new Map<string, UiPart>();
    const reconnected = new Map<string, UiPart>();
    const broadcasts: UiPart[] = [];
    const session = {
      sessionManager: { getHeader: () => undefined },
      agent: { state: { tools: [] } },
      systemPrompt: "",
      getSteeringMessages: () => [],
      getFollowUpMessages: () => [],
      getSessionStats: () => ({ tokens: {}, cost: 0 }),
      state: { streamingMessage: nestedAssistant },
    };
    const projection = createCakeSessionRuntimeEventProjection({
      session: session as unknown as AgentSession,
      sessionId: "session-1",
      emit: (event) => {
        if (event.type !== "part-updated") return;
        broadcasts.push(event.part);
        continuous.set(event.part.id, event.part);
        reconnected.set(event.part.id, event.part);
      },
      compactionQueuedMessages: () => [],
      isDisposed: () => false,
    });
    const update = (limit: number) => {
      const message = {
        ...nestedAssistant,
        content: [{ type: "toolCall" as const, id: "lookup", name: "read", arguments: { limit } }],
      };
      session.state.streamingMessage = message;
      projection.projectEvent({
        type: "message_update",
        message,
        assistantMessageEvent: {
          type: "toolcall_delta",
          contentIndex: 0,
          delta: "",
          partial: message,
        },
      });
    };
    const input = (limit: number) =>
      expect.objectContaining({
        kind: "tool",
        input: JSON.stringify({ limit }, null, 2),
        inputStreaming: true,
      });
    try {
      projection.projectEvent({ type: "message_start", message: nestedAssistant });
      update(1);
      vi.advanceTimersByTime(50);
      expect([...continuous.values()]).toEqual([input(1)]);
      broadcasts.length = 0;

      update(scenario.snapshotLimit);
      const snapshot = projection.streamingParts();
      expect(snapshot).toEqual([input(scenario.snapshotLimit)]);
      expect(broadcasts).toEqual([]);
      reconnected.clear();
      for (const part of snapshot) reconnected.set(part.id, part);
      update(scenario.nextLimit);
      vi.advanceTimersByTime(50);

      const current = projection.streamingParts();
      expect(current).toEqual([input(scenario.nextLimit)]);
      expect([...continuous.values()]).toEqual(current);
      expect([...reconnected.values()]).toEqual(current);
      expect(broadcasts).toHaveLength(scenario.broadcasts);

      update(scenario.nextLimit);
      vi.advanceTimersByTime(50);
      expect(broadcasts).toHaveLength(scenario.broadcasts);
    } finally {
      projection.dispose();
      vi.useRealTimers();
    }
  });

  it("lets a final message supersede a pending streaming update", () => {
    vi.useFakeTimers();
    const events: RuntimeProjectionEvent[] = [];
    const session = {
      sessionManager: { getHeader: () => undefined },
      agent: { state: { tools: [] } },
      systemPrompt: "",
      getSteeringMessages: () => [],
      getFollowUpMessages: () => [],
      getSessionStats: () => ({ tokens: {}, cost: 0 }),
    } as unknown as AgentSession;
    const projection = createCakeSessionRuntimeEventProjection({
      session,
      sessionId: "session-1",
      emit: (event) => events.push(event),
      compactionQueuedMessages: () => [],
      isDisposed: () => false,
    });
    const assistant = (text: string) => ({
      role: "assistant" as const,
      content: [{ type: "text" as const, text }],
    });

    try {
      projection.projectEvent({ type: "message_start", message: assistant("") } as never);
      projection.projectEvent({
        type: "message_update",
        message: assistant("partial"),
        assistantMessageEvent: { type: "text_delta", delta: "partial" },
      } as never);
      projection.projectEvent({
        type: "message_end",
        message: { ...assistant("complete"), stopReason: "stop" },
      } as never);
      vi.advanceTimersByTime(50);

      expect(events.filter((event) => event.type === "part-updated")).toEqual([
        expect.objectContaining({
          part: expect.objectContaining({ text: "complete", status: "complete" }),
        }),
      ]);
    } finally {
      projection.dispose();
      vi.useRealTimers();
    }
  });
});

describe("Cake runtime queued-part projection", () => {
  it("updates a surviving occurrence when the owner of its display row changes", () => {
    const events: RuntimeProjectionEvent[] = [];
    const rows = (ids: string[]) =>
      projectQueuedMessages(
        [],
        ids.map(() => "equal"),
      ).map((part, index) => ({
        ...part,
        queuedInput: {
          itemId: ids[index]!,
          text: "equal",
          attachments: [],
          renderUserMessageAsMarkdown: false,
        },
      }));
    let parts = rows(["first", "second"]);
    // SAFETY: the queue is supplied separately; setup only reads the header, prompt and tools.
    const session = {
      sessionManager: { getHeader: () => undefined },
      agent: { state: { tools: [] } },
      systemPrompt: "",
    } as unknown as AgentSession;
    const projection = createCakeSessionRuntimeEventProjection({
      session,
      sessionId: "session-1",
      emit: (event) => events.push(event),
      queuedParts: () => parts,
      compactionQueuedMessages: () => [],
      isDisposed: () => false,
    });
    const removedId = parts[1]!.id;
    parts = rows(["second"]);
    projection.syncQueuedParts();
    expect(events).toEqual([
      { type: "part-removed", sessionId: "session-1", partId: removedId },
      { type: "part-updated", sessionId: "session-1", part: parts[0] },
    ]);
    projection.dispose();
  });
  it("emits only the queued parts that changed", () => {
    let steering: string[] = [];
    let followUp = ["First", "Remove me", "Last"];
    const events: RuntimeProjectionEvent[] = [];
    // @ts-expect-error -- SAFETY: this focused test reads only the prompt, tool state and queue accessors supplied.
    const session = {
      sessionManager: { getHeader: () => undefined },
      agent: { state: { tools: [] } },
      systemPrompt: "",
      getSteeringMessages: () => steering,
      getFollowUpMessages: () => followUp,
    } as AgentSession;
    const projection = createCakeSessionRuntimeEventProjection({
      session,
      sessionId: "session-1",
      emit: (event) => events.push(event),
      compactionQueuedMessages: () => [],
      isDisposed: () => false,
    });

    const removedId = projectQueuedMessages([], followUp)[1]!.id;
    followUp = ["First", "Last"];
    projection.syncQueuedParts();

    expect(events).toEqual([{ type: "part-removed", sessionId: "session-1", partId: removedId }]);

    events.length = 0;
    followUp = ["First", "Last", "New"];
    projection.syncQueuedParts();

    expect(events).toEqual([
      {
        type: "part-updated",
        sessionId: "session-1",
        part: projectQueuedMessages([], ["New"])[0],
      },
    ]);

    events.length = 0;
    projection.syncQueuedParts();
    expect(events).toEqual([]);

    events.length = 0;
    steering = ["First"];
    followUp = ["Last", "New"];
    projection.syncQueuedParts();

    const previousFirstId = projectQueuedMessages([], ["First"])[0]!.id;
    expect(events).toEqual([
      { type: "part-removed", sessionId: "session-1", partId: previousFirstId },
      {
        type: "part-updated",
        sessionId: "session-1",
        part: projectQueuedMessages(["First"], [])[0],
      },
    ]);

    projection.dispose();
  });
});
