import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  alternateReference,
  isShortId,
  knownIds,
  resolveSessionLinkReference,
  resolveSessionReference,
  resolveShortId,
  sessionReference,
  shortId,
} from "../../../src/contracts/project-sessions/session-reference";
import {
  CAKE_CHAT_REFERENCE,
  CAKE_CHAT_SESSION_ID,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import {
  encodeCrossSessionMessage,
  parseCrossSessionMessage,
  projectCrossSessionMessageForAgent,
} from "../../../src/contracts/conversations/cross-session-message";
import { resolveIn } from "../../../src/domain/project-sessions/sessionReferences";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import { createSessionSendBatchOperation } from "../../../src/domain/conversations/cake-session-batch-send-operation";
import { shortIdsIn, withFullIds } from "../../../src/contracts/agent/agent-ids";
import type { JsonObject } from "../../../src/contracts/serialization/json-contract";
import { SessionSendBatchResult } from "../../../src/contracts/conversations/session-send-batch";

const a = "01957936-0000-7000-8000-000112345678";
const b = "01957936-0000-7000-8000-000212345678";
const c = "01957936-0000-7000-8000-000187654321";
const ids = [a, b, c];
const roster = ids.map((sessionId, index) => ({ sessionId, title: `Worker ${index}` }));
const context = { signal: new AbortController().signal, toolCallId: "call", runtime: {} };

const references = {
  expandIds: async (command: string, input: JsonObject) =>
    withFullIds(
      command,
      input,
      await Promise.all(
        shortIdsIn(command, input).map(async (use) => ({
          ...use,
          full: await Effect.runPromise(resolveIn(use.value, roster)),
        })),
      ),
    ),
};

describe("session references", () => {
  it("shows the last eight characters, also when another ID has the same ones", () => {
    expect(sessionReference(a)).toBe("12345678");
    expect(sessionReference(b)).toBe("12345678");
    expect(sessionReference(c)).toBe("87654321");
    expect(shortId(a.toUpperCase())).toBe("12345678");
  });

  it("shows an ID in another format in full", () => {
    for (const id of ["draft-1", "cake-chat-side-1", "session_01AbCdEfGh", "", "12345678"])
      expect(shortId(id)).toBe(id);
  });

  it("finds one item by a short ID, a longer suffix or its full ID", () => {
    for (const reference of ["87654321", "0187654321", c.replaceAll("-", ""), c])
      expect(resolveShortId(reference, ids, "to-do")).toEqual({ ok: true, id: c });
    expect(resolveShortId("12345678", [a, a], "to-do")).toEqual({ ok: true, id: a });
  });

  it("lists the full IDs to choose from instead of picking one", () => {
    expect(resolveShortId("12345678", ids, "to-do")).toEqual({
      ok: false,
      error: `Ambiguous to-do reference: 12345678 matches 2 IDs. Use the full ID: ${a}, ${b}`,
    });
    expect(resolveShortId("ffffffff", ids, "to-do")).toEqual({
      ok: false,
      error: "Unknown to-do reference: ffffffff",
    });
  });

  it("still finds the labels that Cake used to give IDs with the same suffix", () => {
    const label = alternateReference(a);
    expect(isShortId(label)).toBe(true);
    expect(resolveSessionReference(label, ids)).toEqual({ ok: true, sessionId: a });
  });

  it("matches the short and the full ID of one item in a transcript", () => {
    const full = knownIds([a, b, c]);
    expect(full("87654321")).toBe(c);
    expect(full(c)).toBe(c);
    expect(full("12345678")).toBe("12345678");
    expect(full("ffffffff")).toBe("ffffffff");
  });

  it("resolves deep-link short references and bare suffixes, passing other targets through", () => {
    expect(resolveSessionLinkReference("112345678", ids)).toEqual({ ok: true, sessionId: a });
    expect(resolveSessionLinkReference("212345678", ids)).toEqual({ ok: true, sessionId: b });
    expect(resolveSessionLinkReference("87654321", ids)).toEqual({ ok: true, sessionId: c });
    expect(resolveSessionLinkReference(a, ids)).toEqual({ ok: true, sessionId: a });
    expect(resolveSessionLinkReference("alpha", ids)).toEqual({ ok: true, sessionId: "alpha" });
    expect(resolveSessionLinkReference("12345678", ids)).toEqual({
      ok: false,
      error: `Ambiguous session reference: 12345678 matches 2 IDs. Use the full ID: ${a}, ${b}`,
    });
    expect(resolveSessionLinkReference("ffffffff", ids)).toEqual({
      ok: false,
      error: "Unknown session reference: ffffffff",
    });
  });

  it("shortens Project Chat IDs and tells them apart from sessions with the same suffix", () => {
    const chat = "project-chat:" + "a".repeat(56) + "12345678";
    expect(sessionReference(chat)).toBe("12345678");
    expect(resolveSessionReference("12345678", [chat, c])).toEqual({ ok: true, sessionId: chat });
    expect(resolveSessionReference("12345678", [chat, a]).ok).toBe(false);
  });

  it("recognizes canonical Project Chat addresses without a global roster", () => {
    const chat = "project-chat:" + "a".repeat(64);
    expect(resolveSessionReference(chat, [])).toEqual({ ok: true, sessionId: chat });
    expect(resolveSessionReference("project-chat:bad", []).ok).toBe(false);
  });

  it("fails unknown and ambiguous references rather than selecting a recipient", () => {
    expect(resolveSessionReference("12345678", ids)).toMatchObject({
      ok: false,
      error: expect.stringContaining("Ambiguous"),
    });
    expect(resolveSessionReference("ffffffff", ids)).toMatchObject({
      ok: false,
      error: expect.stringContaining("Unknown"),
    });
  });

  it.each(["1234567", "1234567z", "12345678-", "f".repeat(65), a.slice(0, 8)])(
    "rejects malformed reference %s",
    (ref) => {
      expect(resolveSessionReference(ref, ids).ok).toBe(false);
    },
  );

  it("passes exact canonical identities through and accepts uppercase suffix hex", () => {
    expect(resolveSessionReference(a, ids)).toEqual({ ok: true, sessionId: a });
    const uppercaseId = "01957936-0000-7000-8000-0000abcdefab";
    expect(resolveSessionReference("ABCDEFAB", [uppercaseId])).toEqual({
      ok: true,
      sessionId: uppercaseId,
    });
    expect(resolveSessionReference("draft-1", ["draft-1"])).toEqual({
      ok: true,
      sessionId: "draft-1",
    });
  });

  it("uses Cake Chat's distinct label and resolves project-owned suffixes independently", () => {
    expect(sessionReference(CAKE_CHAT_SESSION_ID)).toBe(CAKE_CHAT_REFERENCE);
    expect(resolveSessionReference("cake-chat", ids)).toEqual({
      ok: true,
      sessionId: CAKE_CHAT_SESSION_ID,
    });
    // A Project Session that genuinely owns the suffix still wins.
    const owner = "01957936-0000-7000-8000-000100000001";
    expect(resolveSessionReference("00000001", [owner])).toEqual({ ok: true, sessionId: owner });
    expect(resolveSessionReference("10000001", ids).ok).toBe(false);
    const projected = projectCrossSessionMessageForAgent(
      encodeCrossSessionMessage("Please review.", {
        version: 1,
        messageId: "00000000-0000-4000-8000-000000000001",
        threadId: "00000000-0000-4000-8000-000000000001",
        sequence: 1,
        expectsResponse: true,
        sender: { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat", kind: "cake-chat" },
      }),
    );
    expect(projected).toBe("[Agent cake-chat · request · reply]\nPlease review.");
  });

  it("projects message envelopes and generated notice headers only in agent context", () => {
    const content = encodeCrossSessionMessage(`Session ${a} stopped without replying.`, {
      version: 1,
      messageId: "00000000-0000-4000-8000-000000000001",
      threadId: "00000000-0000-4000-8000-000000000002",
      sequence: 1,
      expectsResponse: false,
      generatedNotice: true,
      sender: { sessionId: a, title: "Authentication review", kind: "project-session" },
    });
    const projected = projectCrossSessionMessageForAgent(content);
    expect(projected).toContain(`Agent ${sessionReference(a)} · notice · ignore`);
    expect(projected).toContain(`Session ${sessionReference(a)} stopped without replying.`);
    expect(projected).not.toContain(a);
    expect(projected).not.toContain("threadId");
    expect(parseCrossSessionMessage(content)?.metadata.sender.sessionId).toBe(a);
    expect(projectCrossSessionMessageForAgent("Ordinary user text")).toBe("Ordinary user text");
  });

  it("emits short IDs in roster text and valid typed results", async () => {
    const outputSchema = Schema.Struct({
      sessions: Schema.Array(Schema.Struct({ sessionId: Schema.String, title: Schema.String })),
    });
    const registry = new CakeOperationRegistry(
      [
        {
          command: "sessions.list",
          topic: "sessions",
          summary: "Roster",
          inputSchema: Schema.Struct({}),
          outputSchema,
          examples: [{}],
          result: "Sessions",
          execute: async () => ({ sessions: roster }),
        },
      ],
      references,
    );
    expect(registry.topicHelp("sessions")).toContain("sessions.list");
    const result = await registry.invoke({ command: "sessions.list" }, context);
    expect(result.text).toContain(sessionReference(a));
    expect(result.text).toContain("Worker 0");
    expect(result.structuredContent).toEqual({
      command: "sessions.list",
      result: { sessions: roster },
    });
  });

  it("gives a batch full IDs, and sends nothing if one short ID names no session", async () => {
    const routed: unknown[] = [];
    const operation = createSessionSendBatchOperation(async (input) => {
      routed.push(input.sessionId);
      return {
        ok: true,
        command: "sessions.send",
        messageId: "00000000-0000-4000-8000-000000000001",
        delivery: "prompt",
        status: "accepted",
      };
    });
    const registry = new CakeOperationRegistry([operation], references);
    const send = (sessionIds: string[]) =>
      registry.invoke(
        {
          command: "sessions.send-batch",
          input: { sessionIds, text: "Review", resultDelivery: "ignore" },
        },
        context,
      );
    await expect(send([a, "ffffffff"])).rejects.toThrow("Unknown session reference: ffffffff");
    expect(routed).toEqual([]);
    const result = await send([a, "87654321"]);
    const output = Schema.decodeUnknownSync(
      Schema.Struct({ command: Schema.String, result: SessionSendBatchResult }),
    )(result.structuredContent).result;
    expect(routed).toEqual([a, c]);
    expect(output.outcomes.map((outcome) => outcome.sessionId)).toEqual([a, c]);
  });

  it("leaves out a native ID that repeats the session ID, which only full IDs show", async () => {
    const registry = new CakeOperationRegistry(
      [
        {
          command: "sessions.info",
          topic: "sessions",
          summary: "Facts",
          inputSchema: Schema.Struct({ sessionId: Schema.String }),
          examples: [{ input: { sessionId: a } }],
          result: "Session",
          execute: async ({ sessionId }) => ({
            ok: true,
            session: { sessionId: String(sessionId), nativeId: String(sessionId) },
          }),
        },
      ],
      references,
    );
    const result = await registry.invoke(
      { command: "sessions.info", input: { sessionId: "87654321" } },
      context,
    );
    expect(result.text).toBe('{"session":{"sessionId":"87654321"}}');
    expect(result.structuredContent).toMatchObject({
      result: { session: { sessionId: c, nativeId: c } },
    });
  });

  it("preserves canonical typed fields when their schema requires UUIDs while shortening text", async () => {
    const id = "00000000-0000-4000-8000-000112345678";
    const outputSchema = Schema.Struct({ sessionId: Schema.String.check(Schema.isUUID(4)) });
    const registry = new CakeOperationRegistry(
      [
        {
          command: "session.info",
          topic: "sessions",
          summary: "Identity",
          inputSchema: Schema.Struct({}),
          outputSchema,
          examples: [{}],
          result: "Session",
          execute: async () => ({ sessionId: id }),
        },
      ],
      references,
    );
    const result = await registry.invoke({ command: "session.info" }, context);
    expect(result.text).toContain("12345678");
    expect(result.structuredContent).toEqual({
      command: "session.info",
      result: { sessionId: id },
    });
  });
});
