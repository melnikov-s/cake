import { describe, expect, it } from "vitest";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { encodeCrossSessionMessage } from "../../../src/contracts/conversations/cross-session-message";
import {
  abandonedRetryEntryType,
  consumedInputAt,
  omittedFailedReplyId,
  recoveryInputEntryType,
  restartDecision,
  restartResumePrompt,
  unfinishedTools,
} from "../../../src/services/pi/runtime/restart-recovery";
import { turnRecoveryMessageType } from "../../../src/services/pi/runtime/turn-recovery";

type Message = Extract<SessionEntry, { type: "message" }>["message"];
let id = 0;
const message = (value: Message): SessionEntry => ({
  type: "message",
  id: String(++id),
  parentId: null,
  timestamp: new Date(0).toISOString(),
  message: value,
});
const marker = (turnId = "turn"): SessionEntry => ({
  type: "custom",
  customType: recoveryInputEntryType,
  data: { turnId, timestamp: 0 },
  id: String(++id),
  parentId: null,
  timestamp: new Date(0).toISOString(),
});
const user = () => message({ role: "user", content: "work", timestamp: 0 });
const assistant = (overrides: Partial<AssistantMessage> = {}) =>
  message({
    role: "assistant",
    content: [{ type: "text", text: "Done" }],
    api: "openai-completions",
    provider: "fixture",
    model: "fixture",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
    stopReason: "stop",
    timestamp: 0,
    ...overrides,
  });
const call = () =>
  assistant({
    content: [{ type: "toolCall", id: "mutation", name: "bash", arguments: { command: "mutate" } }],
    stopReason: "toolUse",
  });
const result = () =>
  message({
    role: "toolResult",
    toolCallId: "mutation",
    toolName: "bash",
    content: [{ type: "text", text: "success" }],
    isError: false,
    timestamp: 0,
  });

const base = () => ({ id: String(++id), parentId: null, timestamp: new Date(0).toISOString() });
const omission = (target: SessionEntry): SessionEntry => ({
  ...base(),
  type: "context_edit",
  targetId: target.id,
  replacement: null,
});
const abandoned = (target: SessionEntry): SessionEntry => ({
  ...base(),
  type: "custom",
  customType: abandonedRetryEntryType,
  data: { replyId: target.id },
});

describe("restart transcript reconciliation", () => {
  it("requires Pi consumption metadata plus the persisted input, and preserves delivery time across restart", () => {
    const consumed: SessionEntry = {
      ...marker(),
      data: { turnId: "turn", timestamp: 0, consumedAt: 3_600_000 },
    } as SessionEntry;
    expect(consumedInputAt([user()], "turn")).toBeUndefined();
    expect(consumedInputAt([consumed], "turn")).toBeUndefined();
    expect(consumedInputAt([consumed, user()], "turn")).toBe(3_600_000);
    expect(consumedInputAt([consumed, user(), call()], "turn")).toBe(3_600_000);
    expect(consumedInputAt([consumed, user(), assistant()], "turn")).toBe(3_600_000);
    expect(consumedInputAt([consumed, user()], "different")).toBeUndefined();
  });
  it("only resubmits input which Pi has not consumed", () => {
    expect(restartDecision([], "turn").kind).toBe("pending");
    expect(restartDecision([marker()], "turn").kind).toBe("pending");
  });
  it("resumes both crash-at-user and clean-quit aborted streams without replaying the user message", () => {
    expect(restartDecision([marker(), user()], "turn").kind).toBe("resume");
    expect(
      restartDecision([marker(), user(), assistant({ stopReason: "aborted" })], "turn").kind,
    ).toBe("resume");
  });
  it("waits for the answer that Cake asked for again after an empty one", () => {
    const empty = assistant({ content: [] });
    const again: SessionEntry = {
      ...base(),
      type: "custom_message",
      customType: turnRecoveryMessageType,
      content: "Continue",
      display: false,
    };
    const branch = [marker(), user(), empty, again];
    expect(restartDecision(branch, "turn").kind).toBe("resume");
    expect(restartDecision([...branch, assistant()], "turn")).toMatchObject({
      kind: "settled",
      result: { text: "Done" },
    });
    expect(restartDecision([...branch, empty], "turn")).toMatchObject({
      kind: "settled",
      result: { text: "" },
    });
  });
  it("reconciles an already completed reply idempotently instead of generating it again", () => {
    const branch = [marker(), user(), assistant()];
    expect(restartDecision(branch, "turn")).toEqual({
      kind: "settled",
      result: { entryId: expect.any(String), stopReason: "stop", text: "Done" },
    });
  });
  it("preserves failed outcomes instead of automatically restarting failed work", () => {
    expect(
      restartDecision(
        [marker(), user(), assistant({ stopReason: "error", errorMessage: "provider failed" })],
        "turn",
      ),
    ).toEqual({
      kind: "settled",
      result: {
        entryId: expect.any(String),
        stopReason: "error",
        text: "Done",
        errorMessage: "provider failed",
      },
    });
  });
  it("never replays a tool whose side effect might have completed without a saved result", () => {
    const ambiguous = [marker(), user(), call()];
    expect(restartDecision(ambiguous, "turn")).toEqual({
      kind: "resume",
      interruptedTools: [
        { type: "toolCall", id: "mutation", name: "bash", arguments: { command: "mutate" } },
      ],
    });
    // A later response without a recovery handoff cannot resolve the uncertainty.
    expect(restartDecision([...ambiguous, assistant()], "turn").kind).toBe("resume");
    expect(restartDecision([...ambiguous, result()], "turn").kind).toBe("resume");
    expect(restartDecision([...ambiguous, result(), assistant()], "turn").kind).toBe("settled");
  });
  it("hands uncertainty to the agent, then settles recovery without repeatedly resuming old calls", () => {
    const recovery: SessionEntry = {
      type: "custom_message",
      customType: "cake.restart-recovery",
      content: restartResumePrompt(unfinishedTools([call()])),
      details: { turnId: "turn" },
      display: false,
      id: String(++id),
      parentId: null,
      timestamp: new Date(0).toISOString(),
    };
    const branch = [marker(), user(), call(), recovery];
    expect(restartDecision(branch, "turn")).toEqual({ kind: "resume", interruptedTools: [] });
    expect(restartDecision([...branch, assistant()], "turn").kind).toBe("settled");
    expect(restartDecision([...branch, call()], "turn")).toMatchObject({
      kind: "resume",
      interruptedTools: [{ id: "mutation" }],
    });
    expect(restartDecision([recovery, assistant()], "turn").kind).toBe("settled");
    const request = message({
      role: "user",
      timestamp: 0,
      content: encodeCrossSessionMessage("Original assignment", {
        version: 1,
        messageId: "20000000-0000-4000-8000-000000000002",
        threadId: "20000000-0000-4000-8000-000000000003",
        sequence: 1,
        expectsResponse: true,
        sender: { sessionId: "requester", title: "Requester", kind: "project-session" },
      }),
    });
    expect(
      restartDecision([marker(), request, call(), recovery, assistant()], "turn"),
    ).toMatchObject({
      kind: "settled",
      result: { respondsToSessionId: "requester" },
    });
    expect(recovery.content).toContain('"name":"bash"');
    expect(recovery.content).toContain('"command":"mutate"');
    expect(restartResumePrompt([], "!mutate")).toContain('"!mutate"');
  });
  it("keeps later answers, failures and unfinished tools out of an earlier input", () => {
    const first = [marker(), user(), assistant()];
    for (const later of [
      assistant({ content: [{ type: "text", text: "Later answer" }] }),
      assistant({ stopReason: "error", errorMessage: "Later failure" }),
      call(),
    ]) {
      expect(restartDecision([...first, marker("later"), user(), later], "turn")).toEqual({
        kind: "settled",
        result: { entryId: expect.any(String), stopReason: "stop", text: "Done" },
      });
    }
  });
  it("shares the final answer across steering inputs in the same unfinished run", () => {
    const branch = [marker(), user(), call(), result(), marker("steer"), user(), assistant()];
    for (const turnId of ["turn", "steer"])
      expect(restartDecision(branch, turnId)).toEqual({
        kind: "settled",
        result: { entryId: expect.any(String), stopReason: "stop", text: "Done" },
      });
  });
  it("uses a successful retry in the same run rather than the preceding provider error", () => {
    expect(
      restartDecision([marker(), user(), assistant({ stopReason: "error" }), assistant()], "turn"),
    ).toEqual({
      kind: "settled",
      result: { entryId: expect.any(String), stopReason: "stop", text: "Done" },
    });
  });
  it("resumes a failed reply that Pi was going to try again, unless its turn ended", () => {
    const failed = assistant({ stopReason: "error" });
    const waiting = [marker(), user(), failed, omission(failed)];
    expect(restartDecision(waiting, "turn")).toEqual({ kind: "resume", interruptedTools: [] });
    expect(omittedFailedReplyId(waiting)).toBe(failed.id);
    expect(omittedFailedReplyId([marker(), user(), failed])).toBeUndefined();
    expect(omittedFailedReplyId([...waiting, assistant()])).toBeUndefined();

    const ended = [...waiting, abandoned(failed)];
    const settled = { kind: "settled", result: { entryId: failed.id, stopReason: "error" } };
    expect(restartDecision(ended, "turn")).toMatchObject(settled);
    expect(restartDecision([...ended, marker("later"), user(), assistant()], "turn")).toMatchObject(
      settled,
    );
    // The last retry failed too, and Pi doesn't leave that reply out.
    const last = assistant({ stopReason: "error" });
    expect(restartDecision([...waiting, last], "turn")).toMatchObject({
      kind: "settled",
      result: { entryId: last.id },
    });
  });
  it("gives steering during the wait and its turn the same answer", () => {
    const failed = assistant({ stopReason: "error" });
    const branch = [marker(), user(), failed, omission(failed), marker("steer"), user()];
    for (const turnId of ["turn", "steer"]) {
      expect(restartDecision(branch, turnId).kind).toBe("resume");
      expect(restartDecision([...branch, assistant()], turnId)).toMatchObject({
        kind: "settled",
        result: { stopReason: "stop", text: "Done" },
      });
    }
  });
  it("doesn't count the calls of a failed reply as run, since Pi never runs them", () => {
    const failed = assistant({
      content: [{ type: "toolCall", id: "partial", name: "bash", arguments: {} }],
      stopReason: "error",
    });
    const branch = [marker(), user(), failed];
    expect(restartDecision(branch, "turn")).toMatchObject({
      kind: "settled",
      result: { stopReason: "error" },
    });
    branch.push(omission(failed));
    expect(restartDecision(branch, "turn")).toEqual({ kind: "resume", interruptedTools: [] });
    expect(restartDecision([...branch, assistant()], "turn")).toMatchObject({
      kind: "settled",
      result: { stopReason: "stop" },
    });
  });
  it("does not include an answer triggered by a subsequent custom worker report", () => {
    const report: SessionEntry = {
      type: "custom_message",
      customType: "cake.subagent-completion",
      content: "Worker done",
      display: false,
      id: String(++id),
      parentId: null,
      timestamp: new Date(0).toISOString(),
    };
    expect(restartDecision([marker(), user(), assistant(), report, call()], "turn")).toEqual({
      kind: "settled",
      result: { entryId: expect.any(String), stopReason: "stop", text: "Done" },
    });
  });
  it("does not use historical work before this accepted input's marker", () => {
    expect(restartDecision([call(), marker(), user()], "turn").kind).toBe("resume");
    expect(restartDecision([marker("another"), user(), assistant()], "turn").kind).toBe("pending");
  });
});
