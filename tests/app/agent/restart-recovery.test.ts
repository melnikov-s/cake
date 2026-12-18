import { describe, expect, it, vi } from "vitest";
import { bindLocalPi } from "../../../src/adapters/local-pi/local-pi";
import { recoverTurn } from "../../../src/control-plane/coordinator/recover-turn";
import type { AgentSession, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { encodeCrossSessionMessage } from "../../../src/contracts/conversations/cross-session-message";
import {
  consumedInputAt,
  recoveryInputEntryType,
  restartDecision,
  restartResumePrompt,
  unfinishedTools,
} from "../../../src/services/pi/runtime/restart-recovery";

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

describe("restart transcript reconciliation", () => {
  it("does not resubmit a malformed or conflicting native receipt", async () => {
    for (const entries of [
      [{ ...marker(), data: { turnId: "turn" } }, user()],
      [marker(), message({ role: "user", content: "another", timestamp: 42 })],
      [marker(), assistant()],
    ]) {
      const sessionManager = { getSessionId: () => "session", getBranch: () => entries };
      const runtime = bindLocalPi({ sessionManager } as unknown as AgentSession, true);
      const actions = { sendPending: vi.fn(), resume: vi.fn(), settled: vi.fn() };
      await expect(recoverTurn(runtime, "turn", actions)).rejects.toThrow("not resent");
      expect(actions.sendPending).not.toHaveBeenCalled();
      expect(actions.resume).not.toHaveBeenCalled();
      expect(actions.settled).not.toHaveBeenCalled();
    }
  });

  it.each(["pending", "resume", "uncertain"] as const)(
    "requires terminal evidence after resume, not %s",
    async (kind) => {
      const after = { kind, instruction: "continue", reason: "unconfirmed branch" };
      const inspect = vi
        .fn()
        .mockReturnValueOnce({ kind: "resume", instruction: "check" })
        .mockReturnValue(after);
      const actions = { sendPending: vi.fn(), resume: vi.fn(), settled: vi.fn() };
      await expect(recoverTurn({ inspect }, "turn", actions)).rejects.toMatchObject({
        name: "RecoveryUncertainError",
      });
      expect(actions.resume).toHaveBeenCalledExactlyOnceWith("check");
      expect(actions.sendPending).not.toHaveBeenCalled();
      expect(actions.settled).not.toHaveBeenCalled();
    },
  );

  it("keeps a token-limited answer attached to its original failed turn", () => {
    const cutOff = assistant({ stopReason: "length" });
    expect(
      restartDecision([marker(), user(), cutOff, marker("next"), user(), assistant()], "turn"),
    ).toMatchObject({
      kind: "settled",
      result: { entryId: cutOff.id, stopReason: "length" },
    });
  });

  it("never resends a consumed input from a different native branch", async () => {
    const sessionManager = {
      getSessionId: () => "session",
      getBranch: () => [],
      getEntries: () => [marker(), user(), assistant()],
    };
    const runtime = bindLocalPi({ sessionManager } as unknown as AgentSession, true);
    const actions = { sendPending: vi.fn(), resume: vi.fn(), settled: vi.fn() };
    await expect(recoverTurn(runtime, "turn", actions)).rejects.toThrow("another branch");
    expect(actions.sendPending).not.toHaveBeenCalled();
    expect(actions.resume).not.toHaveBeenCalled();
    expect(actions.settled).not.toHaveBeenCalled();
  });

  it("hands uncertain tool effects to a continuation once and reuses the persisted answer", async () => {
    const branch = [marker(), user(), call()];
    const sessionManager = { getSessionId: () => "session", getBranch: () => branch };
    const runtime = bindLocalPi({ sessionManager } as unknown as AgentSession, true);
    const actions = {
      sendPending: vi.fn(),
      resume: vi.fn(async () => {
        branch.push(result(), assistant());
      }),
      settled: vi.fn(),
    };
    await recoverTurn(runtime, "turn", actions);
    await recoverTurn(runtime, "turn", actions);
    expect(actions.sendPending).not.toHaveBeenCalled();
    expect(actions.resume).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("mutate"));
    expect(actions.settled).toHaveBeenCalledTimes(2);
    expect(actions.settled).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "Done", entryId: branch.at(-1)?.id }),
    );
  });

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
