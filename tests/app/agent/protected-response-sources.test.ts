import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vitest";
import { messageReference } from "../../../src/contracts/conversations/message-reference";
import { prepareCoordinatorMessage } from "../../../src/domain/conversations/taskInputs";
import { createSessionFamilyOperations } from "../../../src/domain/session-families/cake-session-family-operations";
import { createGlobalControlOperations } from "../../../src/domain/application/cake-global-control-operations";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import { projectCakeOperationRuntime } from "../../../src/services/pi/runtime/cake-operation-context";
import { readMessageReference } from "../../../src/services/pi/runtime/message-references";
import { fakeTaskInputStorage } from "../../helpers/fakes/taskInputStorage";

const metadata = {
  version: 1 as const,
  messageId: "00000000-0000-4000-8000-000000000001",
  threadId: "00000000-0000-4000-8000-000000000002",
  sequence: 1,
  expectsResponse: true,
  resultDelivery: "reply" as const,
  sender: { sessionId: "worker", title: "Fix the toolbar", kind: "project-session" as const },
};
const protectedInputs = fakeTaskInputStorage({
  isRecipient: () => Effect.succeed(true),
});

describe("reports of sessions with attachments", () => {
  it.effect("keep their text, title and exact source, but bring no attachments", () =>
    Effect.gen(function* () {
      const input = {
        sessionId: "project-chat:coordinator",
        text: "The second button is off by 2 px.",
        attachments: [{ kind: "text" as const, name: "notes.txt", text: "PRIVATE payload" }],
        renderUserMessageAsMarkdown: false,
        crossSession: {
          ...metadata,
          sourceMessageRef: messageReference("worker", "sending-assistant"),
        },
      };
      expect(yield* prepareCoordinatorMessage(input)).toEqual({ ...input, attachments: [] });
      // Without a recorded source, none is made up from the delivery ID.
      const unsourced = { ...input, crossSession: metadata };
      expect(yield* prepareCoordinatorMessage(unsourced)).toEqual({
        ...unsourced,
        attachments: [],
      });
    }).pipe(Effect.provide(protectedInputs)),
  );

  it.effect("rejects a source attributed to another sender rather than minting access", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(
        prepareCoordinatorMessage({
          sessionId: "project-chat:coordinator",
          text: "PRIVATE report",
          attachments: [],
          renderUserMessageAsMarkdown: false,
          crossSession: { ...metadata, sourceMessageRef: messageReference("unrelated", "private") },
        }),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure")
        expect(String(result.failure)).toContain("must belong to the sending session");
    }).pipe(Effect.provide(protectedInputs)),
  );

  it("stamps send/reply/batch origins from the assistant call, never the leaf or model arguments", async () => {
    const sessionManager = SessionManager.inMemory("/workspace");
    const assistantEntryId = sessionManager.appendMessage({
      role: "assistant",
      api: "openai-completions",
      provider: "fixture",
      model: "fixture",
      content: [
        {
          type: "toolCall",
          id: "sending-call",
          name: "cake",
          arguments: { command: "sessions.send", input: { text: "Exact correction" } },
        },
      ],
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "toolUse",
      timestamp: 0,
    });
    sessionManager.appendCustomEntry("later-metadata", {});
    const context = {
      signal: new AbortController().signal,
      toolCallId: "sending-call",
      runtime: projectCakeOperationRuntime({ sessionManager, model: undefined }, "sending-call"),
    };
    const invokeAppControl = vi.fn(async () => ({
      ok: true,
      command: "sessions.send",
      messageId: metadata.messageId,
      delivery: "prompt",
      status: "accepted",
    }));
    const registry = new CakeOperationRegistry(
      createSessionFamilyOperations(() => ({
        invokeAppControl,
        createChildSession: async () => {
          throw new Error("Not used");
        },
      })),
    );
    for (const command of ["sessions.send", "sessions.reply"]) {
      await expect(
        registry.invoke(
          { command, input: { text: "Exact correction", sourceEntryId: "forged" } },
          context,
        ),
      ).rejects.toThrow('does not accept input field "sourceEntryId"');
      await registry.invoke({ command, input: { text: "Exact correction" } }, context);
      expect(invokeAppControl).toHaveBeenLastCalledWith(
        command,
        expect.any(Object),
        expect.any(AbortSignal),
        assistantEntryId,
      );
    }
    await registry.invoke(
      {
        command: "sessions.send-batch",
        input: { sessionIds: ["one", "two"], text: "Exact correction" },
      },
      context,
    );
    expect(invokeAppControl).toHaveBeenLastCalledWith(
      "sessions.send",
      expect.objectContaining({ sessionId: "two" }),
      expect.any(AbortSignal),
      assistantEntryId,
    );
    const original = readMessageReference(sessionManager, { entryId: assistantEntryId });
    expect(original.message.ref).toBe(
      messageReference(sessionManager.getSessionId(), assistantEntryId),
    );
    expect(original.text).toContain("Exact correction");
    const other = SessionManager.inMemory("/unrelated");
    expect(() => readMessageReference(other, { entryId: assistantEntryId })).toThrow(
      "does not exist",
    );
  });

  it("keeps the trusted origin outside global control arguments", async () => {
    const invoke = vi.fn(async () => ({ ok: true }));
    const registry = new CakeOperationRegistry(
      createGlobalControlOperations(
        {
          tools: [
            {
              command: "sessions.send",
              topic: "sessions",
              summary: "Send",
              parameters: { type: "object" },
            },
          ],
          invoke,
        },
        () => {
          throw new Error("Not used");
        },
      ),
    );
    const context = {
      signal: new AbortController().signal,
      toolCallId: "call",
      runtime: { sessionId: "worker", assistantEntryId: "exact" },
    };
    await registry.invoke(
      { command: "sessions.send", input: { text: "Report", sourceEntryId: "forged" } },
      context,
    );
    expect(invoke).toHaveBeenCalledWith(
      {
        name: "sessions.send",
        arguments: { text: "Report", sourceEntryId: "forged" },
        sourceEntryId: "exact",
      },
      expect.any(AbortSignal),
    );
  });
});
