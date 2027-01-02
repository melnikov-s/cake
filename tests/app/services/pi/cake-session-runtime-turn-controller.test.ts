import {
  SessionManager,
  SettingsManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { fixtureModel } from "../../../fixtures/pi-model";
import { artifactTarget } from "../../../fixtures/artifact-presentation";
import {
  namedWindows,
  savedWindowNote,
  withOpenWindows,
} from "../../../fixtures/artifact-window-notes";
import { internalInputEntryType } from "../../../../src/services/pi/runtime/internal-input-projection";
import {
  addArtifactPresentationReminder,
  artifactTargetFromReminder,
} from "../../../../src/contracts/artifacts/artifact-presentation-context";
import type { Attachment } from "../../../../src/contracts/conversations/session-contract";
import { describe, expect, it, vi } from "vitest";
import { createCakeSessionRuntimeTurnController } from "../../../../src/services/pi/runtime/cake-session-runtime-turn-controller";
import { TurnCanceledError } from "../../../../src/services/pi/runtime/RuntimeTurnCompletion";
import { reviewFeedbackMessage } from "../../../../src/contracts/reviews/review-feedback";
import {
  parseCrossSessionMessage,
  encodeCrossSessionMessage,
} from "../../../../src/contracts/conversations/cross-session-message";
import { projectQueuedMessages } from "../../../../src/services/pi/runtime/queued-message-projection";
import { projectConversationDisplay } from "../../../../src/services/pi/runtime/conversation-display-projection";
import { appendToolPrunedBranch } from "../../../../src/services/pi/runtime/session-tool-prune";
import {
  addResponseModeReminder,
  stripResponseModeReminder,
  responseModeReminders,
} from "../../../../src/contracts/conversations/response-mode-reminders";

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createFixture(
  overrides: Partial<AgentSession> = {},
  beforeIdleTurn = async () => undefined,
  executeQueuedCommand?: (command: string, signal: AbortSignal) => Promise<void>,
) {
  const sessionManager = SessionManager.inMemory("/project");
  let steeringCleared = false;
  const session = {
    agent: {
      steer: () => undefined,
      clearSteeringQueue: () => {
        steeringCleared = true;
      },
      peekQueuedMessages: (): readonly string[] => {
        const steering = steeringCleared ? [] : session.getSteeringMessages();
        steeringCleared = false;
        return steering.length ? steering : session.getFollowUpMessages();
      },
    },
    model: fixtureModel,
    settingsManager: SettingsManager.inMemory(),
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    prompt: vi.fn(async (content: string) => {
      sessionManager.appendMessage({ role: "user", content, timestamp: 0 });
    }),
    steer: vi.fn(async () => "queued" as const),
    followUp: vi.fn(async () => "queued" as const),
    compact: vi.fn(async () => undefined),
    executeBash: vi.fn(async () => ({ exitCode: 0, cancelled: false })),
    abortBash: vi.fn(),
    abort: vi.fn(async () => undefined),
    getSteeringMessages: vi.fn(() => []),
    getFollowUpMessages: vi.fn(() => []),
    clearQueue: vi.fn(() => ({ steering: [], followUp: [] })),
    sessionManager,
    ...overrides,
  } as unknown as AgentSession;
  const syncQueuedParts = vi.fn();
  const abortSettled = deferred();
  const onAbortSettled = vi.fn(() => abortSettled.resolve());
  const emitPart = vi.fn();
  const controller = createCakeSessionRuntimeTurnController({
    session,
    isDisposed: () => false,
    allowInputCommands: true,
    ...(executeQueuedCommand ? { executeQueuedCommand } : null),
    beforeIdleTurn,
    withResponseRetries: (operation) => operation(),
    cancelResponseRetries: vi.fn(),
    recovery: { onUserInput: vi.fn(), onAbort: vi.fn(), awaitsContinuation: () => false },
    deliverTrackedUserMessage: (_content, _markdown, deliver) => deliver(),
    syncQueuedParts,
    emitPart,
    emitSnapshot: async () => undefined,
    emitSnapshotInBackground: vi.fn(),
    onAbortSettled,
  });
  return { controller, session, syncQueuedParts, abortSettled, onAbortSettled, emitPart };
}

describe("CakeSessionRuntime turn controller", () => {
  it("joins a queued command delayed in resource preparation and fences its dispatch", async () => {
    const entered = deferred();
    const release = deferred();
    let executed = false;
    const { controller } = createFixture({}, undefined, async (_command, signal) => {
      entered.resolve();
      await release.promise;
      signal.throwIfAborted();
      executed = true;
    });
    await controller.queueCommand("/toolprune");
    await entered.promise;
    expect(controller.writing()).toBe(true);
    await controller.abort();
    let done = false;
    const stopping = controller.waitForStop().then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    release.resolve();
    await stopping;
    expect(executed).toBe(false);
    expect(controller.writing()).toBe(false);
  });

  it("fences an edit suspended inside navigateTree before it can submit", async () => {
    const started = deferred();
    const release = deferred();
    const { controller, session } = createFixture({
      navigateTree: async () => {
        started.resolve();
        await release.promise;
        return { cancelled: false };
      },
    });
    const id = session.sessionManager.appendMessage({
      role: "user",
      content: "Original",
      timestamp: 0,
    });
    const editing = controller.beginEdit(id, []);
    await started.promise;
    expect(controller.writing()).toBe(true);
    await controller.abort();
    release.resolve();
    await expect(editing).rejects.toBeInstanceOf(TurnCanceledError);
    await controller.waitForStop();
    expect(controller.writing()).toBe(false);
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it("does not withdraw or replay a claimed head before Pi removes its identical display row", async () => {
    const displayed = ["same", "same"];
    const waiting = { role: "user" as const, content: "same", timestamp: 0 };
    const steer = { ...waiting, content: "also waiting" };
    const steers: ReturnType<AgentSession["agent"]["peekQueuedMessages"]> = [steer];
    const { controller, session } = createFixture({
      isStreaming: true,
      // SAFETY: withdrawal only inspects the two queue modes and peeks, takes and restores steering.
      agent: {
        steeringMode: "one-at-a-time",
        followUpMode: "one-at-a-time",
        clearSteeringQueue: () => {
          steers.length = 0;
        },
        steer: (message) => {
          steers.push(message);
        },
        peekQueuedMessages: () => (steers.length ? [...steers] : [waiting]),
      } as AgentSession["agent"],
      getSteeringMessages: () => [steer.content],
      getFollowUpMessages: () => displayed,
    });
    const [other, first, second] = (await controller.pendingMessages()).items;
    await expect(controller.removeQueuedMessage(first!.itemId)).rejects.toThrow("queue changed");
    expect(session.followUp).not.toHaveBeenCalled();
    expect(session.clearQueue).not.toHaveBeenCalled();
    expect(steers).toEqual([steer]);
    expect(displayed).toEqual(["same", "same"]);
    displayed.shift();
    controller.queueChanged();
    controller.consumeUserMessage("same");
    expect((await controller.pendingMessages()).items).toEqual([
      other,
      { ...second, partId: first!.partId, position: 1 },
    ]);
  });

  it("holds only undispatched inputs when the agent has already claimed a queue head", async () => {
    const displayed = ["Already claimed", "Still waiting"];
    // Pi may pull a message before it publishes message_start/end and removes
    // that text from the session's display queue.
    const waiting = { role: "user" as const, content: "Still waiting", timestamp: 0 };
    const agent = {
      steeringMode: "one-at-a-time",
      followUpMode: "one-at-a-time",
      clearSteeringQueue: () => undefined,
      peekQueuedMessages: () => [waiting],
    } as AgentSession["agent"];
    const { controller, session } = createFixture({
      isStreaming: true,
      agent,
      pendingMessageCount: displayed.length,
      getFollowUpMessages: () => displayed,
      clearQueue: () => ({ steering: [], followUp: displayed.splice(0) }),
    });
    await controller.setQueuePaused(true);
    expect(await controller.listQueuedMessages()).toEqual({
      steering: [],
      followUp: ["Still waiting"],
    });
    expect(session.abort).not.toHaveBeenCalled();
    Object.assign(session, { isStreaming: false });
    controller.consumeUserMessage("Already claimed");
    controller.settleTurn();
    expect(session.prompt).not.toHaveBeenCalled();
    await controller.setQueuePaused(false);
    expect(session.prompt).toHaveBeenCalledOnce();
    expect(session.prompt).toHaveBeenCalledWith("Still waiting", expect.anything());
  });

  it("retains an input whose Pi preflight finishes after Pause, with its original identity", async () => {
    const displayed = ["Already waiting"];
    const pending = displayed.map((content) => ({ role: "user" as const, content, timestamp: 0 }));
    const agent = {
      steeringMode: "one-at-a-time",
      followUpMode: "one-at-a-time",
      clearSteeringQueue: () => undefined,
      peekQueuedMessages: () => [...pending],
    } as AgentSession["agent"];
    const preflight = deferred();
    const release = deferred();
    const { controller, session } = createFixture({
      isStreaming: true,
      agent,
      getFollowUpMessages: () => displayed,
      clearQueue: () => {
        pending.length = 0;
        return { steering: [], followUp: displayed.splice(0) };
      },
      prompt: vi.fn(async (content: string) => {
        preflight.resolve();
        await release.promise;
        displayed.push(content);
        controller.queueChanged(); // Pi publishes the display update before the actual enqueue.
        pending.push({ role: "user", content, timestamp: 0 });
      }),
    });
    Object.defineProperty(session, "pendingMessageCount", { get: () => displayed.length });
    const result = controller
      .prompt("My pending input", "prompt", [], true, "late-turn")
      .catch((error: unknown) => error);
    await preflight.promise;
    await controller.setQueuePaused(true);
    release.resolve();
    await vi.waitFor(async () =>
      expect((await controller.listQueuedMessages()).followUp).toEqual([
        "Already waiting",
        "My pending input",
      ]),
    );
    const late = controller.queuedParts()[1]!;
    expect(late).toMatchObject({
      queuedInput: { turnId: "late-turn", renderUserMessageAsMarkdown: true },
    });
    expect(pending).toEqual([]);
    await controller.removeQueuedMessage(late.id);
    expect(await result).toBeInstanceOf(TurnCanceledError);
    expect(session.abort).not.toHaveBeenCalled();
  });

  it("withdraws a scheduled input still preparing without aborting the turn or injecting it later", async () => {
    const preparing = deferred();
    const release = deferred();
    const { controller, session } = createFixture({}, async () => {
      preparing.resolve();
      await release.promise;
    });
    const pending = controller.prompt("Scheduled input", "steer", [], false, "scheduled-input");
    const canceled = pending.catch((error: unknown) => error);
    await preparing.promise;
    await controller.cancelScheduledInput("scheduled-input");
    release.resolve();
    expect(await canceled).toBeInstanceOf(TurnCanceledError);
    expect(session.prompt).not.toHaveBeenCalled();
    expect(session.abort).not.toHaveBeenCalled();
  });
  it("acknowledges Stop while Pi cleanup is hung, and fences the next input until it ends", async () => {
    const cleanup = deferred();
    const delivered = deferred();
    const { controller, session, abortSettled } = createFixture({
      isStreaming: true,
      abort: vi.fn(() => cleanup.promise),
      prompt: vi.fn(async () => delivered.resolve()),
    });

    // This await must finish without releasing cleanup: no timer/deadline race.
    await controller.abort();
    expect(session.abort).toHaveBeenCalledOnce();
    expect(controller.cancellationPending()).toBe(true);
    let joined = false;
    const joining = controller.waitForStop().then(() => {
      joined = true;
    });
    const next = controller.prompt("Next input", "prompt", []);
    await Promise.resolve();
    expect(session.prompt).not.toHaveBeenCalled();
    expect(joined).toBe(false);

    Object.assign(session, { isStreaming: false });
    cleanup.resolve();
    await abortSettled.promise;
    await joining;
    expect(joined).toBe(true);
    await delivered.promise;
    await next;
    expect(controller.cancellationPending()).toBe(false);
    expect(session.prompt).toHaveBeenCalledOnce();
  });

  it("a second Stop prevents input waiting on cleanup from resuming", async () => {
    const cleanup = deferred();
    const { controller, session, abortSettled } = createFixture({ abort: () => cleanup.promise });
    await controller.abort();
    const next = controller.prompt("Never execute this", "prompt", []);
    const canceled = next.catch((error: Error) => error.message);
    await controller.abort();
    cleanup.resolve();
    await abortSettled.promise;
    expect(await canceled).toBe("Session was aborted");
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it("keeps queued work out of Pi during cleanup and honors removal before restoring it", async () => {
    const cleanup = deferred();
    let followUp = ["Do not resume"];
    const { controller, session, abortSettled } = createFixture({
      isStreaming: true,
      abort: () => cleanup.promise,
      getFollowUpMessages: () => followUp,
      clearQueue: () => {
        const removed = followUp;
        followUp = [];
        return { steering: [], followUp: removed };
      },
    });
    await controller.abort();
    expect(followUp).toEqual([]);
    const [queued] = controller.queuedParts();
    await controller.removeQueuedMessage(queued!.id);
    cleanup.resolve();
    await abortSettled.promise;
    expect(session.followUp).not.toHaveBeenCalled();
    expect(session.prompt).not.toHaveBeenCalled();
    expect(controller.queuedParts()).toEqual([]);
  });

  it("does not reuse Pi after cleanup rejects", async () => {
    const failure = new Error("Tool cleanup failed");
    const { controller, session, abortSettled, onAbortSettled } = createFixture({
      abort: async () => {
        throw failure;
      },
    });
    await controller.abort();
    await abortSettled.promise;
    expect(onAbortSettled).toHaveBeenCalledWith(failure);
    await expect(controller.waitForStop()).rejects.toBe(failure);
    await expect(controller.prompt("Unsafe next turn", "prompt", [])).rejects.toBe(failure);
    expect(session.prompt).not.toHaveBeenCalled();
    expect(controller.cancellationPending()).toBe(true);
  });

  it("signals bash cancellation immediately but waits for its actual exit and ignores late output", async () => {
    const exit = deferred();
    let output: ((chunk: string) => void) | undefined;
    const { controller, session, emitPart, abortSettled } = createFixture({
      executeBash: vi.fn(async (_command, onOutput) => {
        output = onOutput;
        await exit.promise;
        return { output: "late", exitCode: 0, cancelled: true, truncated: false };
      }) as AgentSession["executeBash"],
    });
    const command = controller.prompt("!slow", "prompt", []).catch((error: Error) => error.message);
    Object.assign(session, { isBashRunning: true });
    await controller.abort();
    expect(session.abortBash).toHaveBeenCalledOnce();
    const count = emitPart.mock.calls.length;
    output?.("late output");
    expect(emitPart).toHaveBeenCalledTimes(count);
    expect(controller.cancellationPending()).toBe(true);
    Object.assign(session, { isBashRunning: false });
    exit.resolve();
    expect(await command).toBe("Session was aborted");
    await abortSettled.promise;
    expect(emitPart).toHaveBeenCalledTimes(count);
  });

  const attachedInputs: Attachment[] = [
    { kind: "image", name: "screenshot.png", data: "AAA=", mimeType: "image/png" },
    {
      kind: "file",
      name: "log.txt",
      path: "/inputs/log.txt",
      inputReference: {
        kind: "input",
        id: "20000000-0000-4000-8000-000000000001",
        name: "log.txt",
        mimeType: "text/plain",
        byteLength: 42,
      },
    },
  ];

  it.each(["success", "failure", "cancel"] as const)(
    "releases text, image pixels and input refs together after tool navigation (%s), without a compaction_end event",
    async (outcome) => {
      const navigation = deferred();
      const delivered = deferred();
      const prompt = vi.fn<AgentSession["prompt"]>(async () => delivered.resolve());
      const { controller, session } = createFixture({
        model: { ...fixtureModel, input: ["text", "image"] },
        prompt,
      });
      const compact = controller.withToolPruning(async () => {
        // navigateTree sets isCompacting, but emits no normal compaction_end.
        Object.assign(session, { isCompacting: true });
        await navigation.promise;
        Object.assign(session, { isCompacting: false });
        if (outcome !== "success") throw new Error(outcome);
      });
      const compacted = compact.catch((error: Error) => error.message);
      const accepted = controller.prompt("Review both", "prompt", attachedInputs, true, "turn-1");
      await Promise.resolve();
      expect(controller.toolPruningActive()).toBe(true);
      const [queued] = controller.queuedParts();
      expect(queued).toMatchObject({
        text: "Review both",
        queuedInput: { attachments: attachedInputs, turnId: "turn-1" },
      });
      expect(prompt).not.toHaveBeenCalled();
      navigation.resolve();
      expect(await compacted).toBe(outcome === "success" ? undefined : outcome);
      await delivered.promise;
      await accepted;
      expect(prompt).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('"inputReference":'),
        expect.objectContaining({
          images: [{ type: "image", data: "AAA=", mimeType: "image/png" }],
        }),
      );
      expect(prompt.mock.calls[0]?.[0]).toContain("Review both");
      expect(prompt.mock.calls[0]?.[0]).toContain("/inputs/log.txt");
      expect(controller.toolPruningActive()).toBe(false);
      controller.dispose();
    },
  );

  it("does not navigate away from an attached send admitted before Pi starts streaming", async () => {
    const delivery = deferred();
    const { controller, session } = createFixture({
      model: { ...fixtureModel, input: ["text", "image"] },
      prompt: vi.fn(async () => delivery.promise),
    });
    const accepted = controller.prompt("Review both", "prompt", attachedInputs);
    const navigate = vi.fn(async () => undefined);
    await expect(controller.withToolPruning(navigate)).rejects.toThrow(
      "Wait for the current operation before tool pruning",
    );
    expect(navigate).not.toHaveBeenCalled();
    delivery.resolve();
    await accepted;
    expect(session.prompt).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("/inputs/log.txt"),
      expect.objectContaining({
        images: [{ type: "image", data: "AAA=", mimeType: "image/png" }],
      }),
    );
    controller.dispose();
  });

  it("keeps a complete held input through abort and removes it without later delivery", async () => {
    const navigation = deferred();
    const { controller, session, abortSettled } = createFixture({
      model: { ...fixtureModel, input: ["text", "image"] },
    });
    const compact = controller.withToolPruning(() => navigation.promise);
    const accepted = controller.prompt("Review both", "prompt", attachedInputs, false, "turn-1");
    const canceled = accepted.catch((error: Error) => error.message);
    await Promise.resolve();
    await controller.abort();
    await abortSettled.promise;
    expect(session.followUp).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("/inputs/log.txt"),
      [{ type: "image", data: "AAA=", mimeType: "image/png" }],
    );
    // The Pi queue owns the input after abort. Project it as Pi does.
    const content = vi.mocked(session.followUp).mock.calls[0]![0];
    vi.mocked(session.getFollowUpMessages).mockReturnValue([content]);
    const [part] = controller.queuedParts();
    expect(part).toMatchObject({ queuedInput: { attachments: attachedInputs } });
    vi.mocked(session.clearQueue).mockImplementation(() => {
      vi.mocked(session.getFollowUpMessages).mockReturnValue([]);
      return { steering: [], followUp: [content] };
    });
    await controller.removeQueuedMessage(part!.id);
    expect(await canceled).toBe("Queued input was canceled");
    navigation.resolve();
    await compact;
    expect(session.prompt).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("clears only sent artifact context once, independently per conversation and after controller reload", async () => {
    const first = createFixture();
    const other = createFixture();
    const outside = (text: string) => addArtifactPresentationReminder(text, null);
    await first.controller.prompt(outside("fresh outside"), "prompt", []);
    expect(vi.mocked(first.session.prompt).mock.calls.at(-1)?.[0]).toBe("fresh outside");
    // Opening/closing a viewer sends nothing, so it cannot enter the branch state.
    await first.controller.prompt(outside("viewed but never sent"), "prompt", []);
    expect(vi.mocked(first.session.prompt).mock.calls.at(-1)?.[0]).toBe("viewed but never sent");
    await first.controller.prompt(
      addArtifactPresentationReminder("inside", artifactTarget),
      "prompt",
      [],
    );
    first.controller.dispose();
    const manager = first.session.sessionManager;
    const restored = createFixture({
      sessionManager: manager,
      prompt: vi.fn(async (content) => {
        manager.appendMessage({ role: "user", content, timestamp: 1 });
      }),
    });
    await other.controller.prompt(outside("independent"), "prompt", []);
    expect(vi.mocked(other.session.prompt).mock.calls[0]?.[0]).toBe("independent");
    await restored.controller.prompt(outside("first outside"), "prompt", []);
    await restored.controller.prompt(outside("repeated outside"), "prompt", []);
    await restored.controller.prompt(
      addArtifactPresentationReminder("re-entry", artifactTarget),
      "prompt",
      [],
    );
    await restored.controller.prompt(outside("second exit"), "prompt", []);
    expect(
      vi
        .mocked(restored.session.prompt)
        .mock.calls.map(([text]) => artifactTargetFromReminder(text)),
    ).toEqual([false, undefined, true, false]);
    expect(manager.getBranch().filter((entry) => entry.type === "message")).toHaveLength(7);
    restored.controller.dispose();
    other.controller.dispose();
  });

  it("names the artifacts in their own windows only when they changed, and again after compaction", async () => {
    const { controller, session } = createFixture();
    const manager = session.sessionManager;
    const send = async (...revisions: number[]) => {
      const text = withOpenWindows("Look at this", ...revisions);
      const origin = {
        _tag: "UserWithReminders" as const,
        text,
        userText: "Look at this",
        notices: [],
      };
      // Pi's transcript keeps what was prepared beside what was sent.
      manager.appendCustomEntry(internalInputEntryType, { timestamp: 0, origin });
      await controller.prompt(text, "prompt", []);
      return namedWindows(vi.mocked(session.prompt).mock.calls.at(-1)![0]);
    };
    const compact = () => {
      const kept = manager.appendMessage({ role: "user", content: "Kept", timestamp: 1 });
      manager.appendCompaction("The user has a floor plan open.", kept, 100);
    };
    const first = ["cake://artifact/plan@r1"];
    expect(await send()).toBeUndefined();
    expect(await send(1)).toEqual(first);
    expect(await send(1)).toBeUndefined();
    expect(await send(1)).toBeUndefined();
    compact();
    expect(await send(1)).toEqual(first);
    expect(await send(1)).toBeUndefined();
    expect(await send(2)).toEqual(["cake://artifact/plan@r2"]);
    compact();
    expect(await send()).toEqual([]);
    expect(await send()).toBeUndefined();
    compact();
    expect(await send()).toBeUndefined();
    // A saved chat last heard in the earlier form of the note that the window is open.
    manager.appendMessage({
      role: "user",
      content: `Earlier\n\n${savedWindowNote}`,
      timestamp: 2,
    });
    expect(await send()).toEqual([]);
    controller.dispose();
  });

  it("sends an ordinary attached input once without compaction", async () => {
    const { controller, session } = createFixture({
      model: { ...fixtureModel, input: ["text", "image"] },
    });
    await controller.prompt("Review both", "prompt", attachedInputs);
    expect(session.prompt).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("/inputs/log.txt"),
      expect.objectContaining({
        images: [{ type: "image", data: "AAA=", mimeType: "image/png" }],
      }),
    );
    expect(vi.mocked(session.prompt).mock.calls[0]?.[0]).toContain("Review both");
    controller.dispose();
  });

  it("idle-only compaction reserves before preparation, waits for Pi, and releases held inputs", async () => {
    const gate = deferred();
    const started = deferred();
    const { controller, session } = createFixture({
      compact: vi.fn(async () => {
        started.resolve();
        await gate.promise;
        return {
          summary: "Summary",
          firstKeptEntryId: "entry",
          tokensBefore: 100,
          estimatedTokensAfter: 20,
        };
      }),
    });
    const operation = controller.compactIfIdle("Keep decisions");
    expect(controller.idleCompactionActive()).toBe(true);
    expect(await controller.compactIfIdle()).toEqual({ status: "busy" });
    await started.promise;
    const prompt = controller.prompt("Next user input", "prompt", []);
    // Drain the explicit preparation Promise, not a wall-clock delay.
    await Promise.resolve();
    expect(session.prompt).not.toHaveBeenCalled();
    expect(session.abort).not.toHaveBeenCalled();
    expect(session.compact).toHaveBeenCalledWith("Keep decisions");
    gate.resolve();
    expect(await operation).toEqual({ status: "compacted" });
    await prompt;
    expect(session.prompt).toHaveBeenCalledOnce();
    expect(controller.idleCompactionActive()).toBe(false);
    controller.dispose();
  });

  it("idle tool pruning holds new input until completion, never invoking normal Pi compaction", async () => {
    const gate = deferred();
    const { controller, session } = createFixture();
    const compact = vi.fn(async () => gate.promise);
    const operation = controller.toolPruneIfIdle(compact);
    expect(controller.idleCompactionActive()).toBe(true);
    expect(await controller.toolPruneIfIdle(compact)).toEqual({ status: "busy" });
    const prompt = controller.prompt("Next", "prompt", []);
    await Promise.resolve();
    expect(session.prompt).not.toHaveBeenCalled();
    expect(compact).toHaveBeenCalledOnce();
    expect(session.abort).not.toHaveBeenCalled();
    expect(session.compact).not.toHaveBeenCalled();
    gate.resolve();
    expect(await operation).toEqual({ status: "compacted" });
    await prompt;
    expect(session.prompt).toHaveBeenCalledOnce();
    expect(controller.idleCompactionActive()).toBe(false);
    await expect(
      controller.toolPruneIfIdle(async () => {
        throw new Error("Navigation cancelled");
      }),
    ).rejects.toThrow("Navigation cancelled");
    expect(controller.idleCompactionActive()).toBe(false);
    controller.dispose();
  });

  it("idle-only compaction refuses active, compacting, shell and queued sessions without calling Pi", async () => {
    for (const overrides of [
      { isStreaming: true },
      { isCompacting: true },
      { isBashRunning: true },
      { getFollowUpMessages: () => ["queued"] },
      { getSteeringMessages: () => ["steering"] },
    ]) {
      const { controller, session } = createFixture(overrides);
      expect(await controller.compactIfIdle()).toEqual({ status: "busy" });
      const compact = vi.fn(async () => undefined);
      expect(await controller.toolPruneIfIdle(compact)).toEqual({ status: "busy" });
      expect(compact).not.toHaveBeenCalled();
      expect(session.compact).not.toHaveBeenCalled();
      expect(session.abort).not.toHaveBeenCalled();
      controller.dispose();
    }
  });

  it("idle-only compaction refuses a prompt still preparing before Pi begins streaming", async () => {
    const gate = deferred();
    const { controller, session } = createFixture({
      prompt: vi.fn(async () => gate.promise),
    });
    const prompt = controller.prompt("Preparing", "prompt", []);
    expect(await controller.compactIfIdle()).toEqual({ status: "busy" });
    const compact = vi.fn(async () => undefined);
    expect(await controller.toolPruneIfIdle(compact)).toEqual({ status: "busy" });
    expect(compact).not.toHaveBeenCalled();
    expect(session.compact).not.toHaveBeenCalled();
    gate.resolve();
    await prompt;
    controller.dispose();
  });

  it("returns unchanged only for Pi no-op outcomes and preserves actual failures", async () => {
    for (const message of [
      "Already compacted",
      "Nothing to compact (session too small)",
      "Provider failed",
      "Compaction cancelled",
    ]) {
      const { controller, session } = createFixture({
        compact: vi.fn(async () => {
          throw new Error(message);
        }),
      });
      if (message === "Already compacted" || message.startsWith("Nothing to compact"))
        expect(await controller.compactIfIdle()).toEqual({ status: "unchanged" });
      else await expect(controller.compactIfIdle()).rejects.toThrow(message);
      expect(controller.idleCompactionActive()).toBe(false);
      expect(session.abort).not.toHaveBeenCalled();
      controller.dispose();
    }
  });

  it("binds identical user steering and internal follow-up text to their own admission identities", async () => {
    const queues = { steering: [] as string[], followUp: [] as string[] };
    const { controller } = createFixture({
      isStreaming: true,
      getSteeringMessages: () => queues.steering,
      getFollowUpMessages: () => queues.followUp,
      prompt: vi.fn(async (content, options) => {
        queues[options?.streamingBehavior === "steer" ? "steering" : "followUp"].push(content);
      }),
    });
    const text = "<system-reminder>Workboard delivery</system-reminder>";
    const origin = { _tag: "WorkboardDelivery" as const, boardId: "private", sequences: [3] };
    const internal = controller.prompt(
      text,
      "follow-up",
      [],
      false,
      "internal",
      undefined,
      undefined,
      origin,
    );
    const user = controller.prompt(text, "steer", [], false, "user");
    expect(controller.internalInput(text)).toBeUndefined();
    expect(controller.consumeUserMessage(text)).toBe("user");
    expect(controller.internalInput(text)).toEqual(origin);
    expect(controller.consumeUserMessage(text)).toBe("internal");
    controller.settleTurn();
    await Promise.all([internal, user]);
    controller.dispose();
  });
  it("restores queued internal provenance and revokes it on cancellation without hiding a later identical user input", async () => {
    const { controller, session } = createFixture({ isCompacting: true });
    const text =
      "<system-reminder>\nWorkboard delivery (family-board-private): entries #3.\n</system-reminder>";
    const internal = {
      _tag: "WorkboardDelivery" as const,
      boardId: "family-board-private",
      sequences: [3],
    };
    const restored = controller.restorePending({
      turnId: "wake",
      text,
      internal,
      attachments: [],
      markdown: false,
    });
    expect(controller.internalInput(text)).toEqual(internal);
    // A held Workboard delivery is an ordinary, non-editable queue row, not transcript context.
    expect(controller.queuedParts()).toEqual([
      expect.objectContaining({
        kind: "text",
        deliveryState: "queued",
        text: "Workboard entries #3",
        queuedInput: expect.objectContaining({ turnId: "wake", internal: "WorkboardDelivery" }),
      }),
    ]);
    expect(JSON.stringify(controller.queuedParts())).not.toContain("system-reminder");
    expect(controller.pendingRecoveryInputs()).toEqual([
      { turnId: "wake", delivery: "follow-up", text, internal },
    ]);
    await controller.clearQueue();
    await expect(restored).rejects.toBeInstanceOf(TurnCanceledError);
    expect(controller.internalInput(text)).toBeUndefined();
    Object.assign(session, { isCompacting: false });
    await controller.prompt(text, "prompt", []);
    expect(controller.internalInput(text)).toBeUndefined();
    expect(vi.mocked(session.prompt).mock.calls[0]?.[0]).toBe(text);
    controller.dispose();
  });
  it("rejects images for unsupported models or disabled images before starting or queueing a turn", async () => {
    const attachment = {
      kind: "image" as const,
      name: "screenshot.png",
      mimeType: "image/png",
      data: "AAA=",
    };
    for (const blocked of [false, true]) {
      const settingsManager = SettingsManager.inMemory();
      settingsManager.setBlockImages(blocked);
      const { controller, session } = createFixture({
        model: { ...fixtureModel, input: blocked ? ["text", "image"] : ["text"] },
        settingsManager,
      });
      await expect(controller.prompt("Inspect", "prompt", [attachment])).rejects.toThrow(
        "cannot accept images",
      );
      expect(session.prompt).not.toHaveBeenCalled();
      expect(session.followUp).not.toHaveBeenCalled();
      controller.dispose();
    }
  });
  it("captures voice response style through prompt, steering, follow-up and compaction-held delivery", async () => {
    for (const delivery of ["prompt", "steer", "follow-up"] as const) {
      const { controller, session } = createFixture();
      await controller.prompt("Voice", delivery, [], false, undefined, undefined, "voice");
      expect(vi.mocked(session.prompt).mock.calls[0]?.[0]).toBe(
        addResponseModeReminder("Voice", "voice"),
      );
      controller.dispose();
    }
    const { controller, session } = createFixture({ isStreaming: true, isCompacting: true });
    await controller.prompt("Held voice", "follow-up", [], false, undefined, undefined, "voice");
    expect(session.prompt).not.toHaveBeenCalled();
    Object.assign(session, { isCompacting: false });
    controller.compactionEnded(false);
    await vi.waitFor(() => expect(session.prompt).toHaveBeenCalled());
    expect(vi.mocked(session.prompt).mock.calls[0]?.[0]).toContain(responseModeReminders.voice);
    controller.dispose();
  });
  it("defaults to text and adds reminders only at voice/text transitions", async () => {
    const { controller, session } = createFixture();
    await controller.prompt("Initial text", "prompt", []);
    await controller.prompt("More text", "prompt", [], false, undefined, undefined, "text");
    await controller.prompt("Start voice", "prompt", [], false, undefined, undefined, "voice");
    await controller.prompt("Stay voice", "prompt", [], false, undefined, undefined, "voice");
    await controller.prompt("Back to text", "prompt", []);
    await controller.prompt("Stay text", "prompt", []);
    await controller.prompt("Voice again", "prompt", [], false, undefined, undefined, "voice");
    expect(vi.mocked(session.prompt).mock.calls.map(([text]) => text)).toEqual([
      "Initial text",
      "More text",
      addResponseModeReminder("Start voice", "voice"),
      "Stay voice",
      addResponseModeReminder("Back to text", "text"),
      "Stay text",
      addResponseModeReminder("Voice again", "voice"),
    ]);
    controller.dispose();
  });

  it("discloses only mode transitions and Tool Prune removes them from replay and display, resetting the default", async () => {
    const { controller, session } = createFixture();
    await controller.prompt("Initial text", "prompt", []);
    await controller.prompt("Start voice", "prompt", [], false, undefined, undefined, "voice");
    await controller.prompt("Stay voice", "prompt", [], false, undefined, undefined, "voice");
    await controller.prompt("Back to text", "prompt", []);
    await controller.prompt("Stay text", "prompt", []);
    // Finish in voice mode to prove compacted context does not inherit the removed guidance.
    await controller.prompt("Voice again", "prompt", [], false, undefined, undefined, "voice");
    const reminders = projectConversationDisplay(session.sessionManager).filter(
      (part) => part.kind === "context",
    );
    expect(reminders.map((part) => part.text)).toEqual([
      responseModeReminders.voice,
      responseModeReminders.text,
      responseModeReminders.voice,
    ]);
    const leaf = session.sessionManager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "Answer" }],
      api: "openai-responses",
      provider: "openai",
      model: "fixture",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: 0,
    });
    appendToolPrunedBranch(session.sessionManager, leaf);
    expect(
      session.sessionManager
        .buildSessionContext()
        .messages.map((message) =>
          message.role === "user" || message.role === "assistant" ? message.content : message.role,
        ),
    ).toEqual([
      "Initial text",
      "Start voice",
      "Stay voice",
      "Back to text",
      "Stay text",
      "Voice again",
      [{ type: "text", text: "Answer" }],
    ]);
    // The continuation does not show removed historical context pills.
    expect(
      projectConversationDisplay(session.sessionManager).filter((part) => part.kind === "context"),
    ).toEqual([]);
    await controller.prompt("Default text after compact", "prompt", []);
    await controller.prompt(
      "Voice after compact",
      "prompt",
      [],
      false,
      undefined,
      undefined,
      "voice",
    );
    expect(
      vi
        .mocked(session.prompt)
        .mock.calls.slice(-2)
        .map(([text]) => text),
    ).toEqual([
      "Default text after compact",
      addResponseModeReminder("Voice after compact", "voice"),
    ]);
    controller.dispose();
  });

  it("deduplicates response guidance against preceding queued and compaction-held inputs", async () => {
    for (const delivery of ["prompt", "steer", "follow-up"] as const) {
      for (const isCompacting of [false, true]) {
        const steering: string[] = [];
        const followUp: string[] = [];
        const { controller, session } = createFixture({
          isStreaming: true,
          isCompacting,
          prompt: vi.fn(async (text: string, options) => {
            (options?.streamingBehavior === "steer" ? steering : followUp).push(text);
          }),
          getSteeringMessages: () => steering,
          getFollowUpMessages: () => followUp,
        });
        await controller.prompt("Start voice", delivery, [], false, undefined, undefined, "voice");
        await controller.prompt("Stay voice", delivery, [], false, undefined, undefined, "voice");
        await controller.prompt("Back to text", delivery, []);
        await controller.prompt("Stay text", delivery, []);
        expect((await controller.pendingMessages()).items.map((item) => item.text)).toEqual([
          "Start voice",
          "Stay voice",
          "Back to text",
          "Stay text",
        ]);
        if (isCompacting) {
          Object.assign(session, { isCompacting: false });
          controller.compactionEnded(false);
          await vi.waitFor(() => expect(session.prompt).toHaveBeenCalledTimes(4));
        }
        expect(vi.mocked(session.prompt).mock.calls.map(([text]) => text)).toEqual([
          addResponseModeReminder("Start voice", "voice"),
          "Stay voice",
          addResponseModeReminder("Back to text", "text"),
          "Stay text",
        ]);
        controller.dispose();
      }
    }
  });

  it("recovers the response mode from existing multimodal Pi history rather than controller lifetime", async () => {
    const sessionManager = SessionManager.inMemory("/project");
    sessionManager.appendMessage({
      role: "user",
      content: [
        { type: "text", text: addResponseModeReminder("Earlier", "voice") },
        { type: "image", mimeType: "image/png", data: "AAA=" },
      ],
      timestamp: 0,
    });
    const { controller, session } = createFixture({ sessionManager });
    await controller.prompt("Still voice", "prompt", [], false, undefined, undefined, "voice");
    await controller.prompt("Now text", "prompt", []);
    expect(vi.mocked(session.prompt).mock.calls.map(([text]) => text)).toEqual([
      "Still voice",
      addResponseModeReminder("Now text", "text"),
    ]);
    controller.dispose();
  });

  it("omitted responseMode explicitly restores text guidance after a voice submission", async () => {
    const { controller, session } = createFixture();
    await controller.prompt("Spoken first", "prompt", [], false, undefined, undefined, "voice");
    await controller.prompt("Normal next", "prompt", []);
    expect(vi.mocked(session.prompt).mock.calls[0]?.[0]).toBe(
      addResponseModeReminder("Spoken first", "voice"),
    );
    expect(vi.mocked(session.prompt).mock.calls[1]?.[0]).toBe(
      addResponseModeReminder("Normal next", "text"),
    );
    controller.dispose();
  });
  it("reordered queued voice and text inputs each retain their own response style rather than a mutable mode flag", async () => {
    const queue: string[] = [];
    const { controller, session } = createFixture({
      isStreaming: true,
      prompt: vi.fn(async (text: string, options) => {
        if (options?.streamingBehavior) queue.push(text);
      }),
      getFollowUpMessages: () => queue,
      clearQueue: () => ({ steering: [], followUp: queue.splice(0) }),
      followUp: vi.fn(async (text: string) => {
        queue.push(text);
        return "queued" as const;
      }),
    });
    await controller.prompt("Voice", "follow-up", [], false, undefined, undefined, "voice");
    await controller.prompt("Text", "follow-up", []);
    const pending = await controller.pendingMessages();
    await controller.reorderPendingMessage({ itemId: pending.items[1]!.itemId, position: 1 });
    expect(queue).toEqual([
      addResponseModeReminder("Text", "text"),
      addResponseModeReminder("Voice", "voice"),
    ]);
    const part = controller.queuedParts()[1]!;
    await controller.sendQueuedMessageNow(part.id);
    expect(vi.mocked(session.prompt).mock.calls.at(-1)?.[0]).toBe(
      addResponseModeReminder("Voice", "voice"),
    );
    expect(queue).toEqual([addResponseModeReminder("Text", "text")]);
  });
  it("display, editable queue payloads and user-message projection exclude exact response-mode reminders", async () => {
    const { controller } = createFixture({ isStreaming: true, isCompacting: true });
    await controller.prompt("Visible voice", "prompt", [], false, undefined, "browser", "voice");
    const [part] = controller.queuedParts();
    expect(part).toMatchObject({
      kind: "text",
      text: "Visible voice",
      queuedInput: { text: "Visible voice" },
    });
    expect((await controller.pendingMessages()).items[0]?.text).toBe("Visible voice");
    expect(
      projectQueuedMessages([], [addResponseModeReminder("Visible text", "voice")])[0],
    ).toMatchObject({ text: "Visible text" });
  });
  it.each(["!printf fixture", "/compact fixture", "  leading whitespace\n\ntrailing whitespace  "])(
    "delivers reviewer edits literally, not as composer commands (%j)",
    async (body) => {
      const { controller, session } = createFixture();
      const encoded = reviewFeedbackMessage("review-session", body);
      await controller.prompt(encoded, "prompt", [], false);
      expect(session.executeBash).not.toHaveBeenCalled();
      expect(session.compact).not.toHaveBeenCalled();
      const content = vi.mocked(session.prompt).mock.calls[0]?.[0];
      expect(content).toBe(encoded);
      expect(parseCrossSessionMessage(encoded)).toMatchObject({
        text: body,
        metadata: { sender: { sessionId: "review-session" } },
      });
    },
  );
  it("voice decoration preserves built-in commands, attachments, cross-session provenance and presentation guidance", async () => {
    const { controller, session } = createFixture();
    await controller.prompt(
      "/compact preserve",
      "prompt",
      [],
      false,
      undefined,
      "browser",
      "voice",
    );
    expect(session.compact).toHaveBeenCalledWith("preserve");
    await controller.prompt("!pwd", "prompt", [], false, undefined, "browser", "voice");
    expect(session.executeBash).toHaveBeenCalledWith(
      "pwd",
      expect.any(Function),
      expect.any(Object),
    );
    const text = encodeCrossSessionMessage("Context", {
      version: 1,
      messageId: "00000000-0000-4000-8000-000000000001",
      threadId: "00000000-0000-4000-8000-000000000002",
      sequence: 1,
      expectsResponse: false,
      sender: {
        sessionId: "peer",
        title: "Peer",
        kind: "project-session",
        projectName: "Project",
        workingDirectory: "/project",
      },
    });
    await controller.prompt(
      text,
      "prompt",
      [{ kind: "image", name: "a.png", mimeType: "image/png", data: "AAA=" }],
      false,
      undefined,
      "browser",
      "voice",
    );
    const call = vi.mocked(session.prompt).mock.calls.at(-1)!;
    expect(call[0]).toContain(text);
    expect(call[0]).toContain("entered Browser Mode");
    expect(call[0]).toContain(responseModeReminders.voice);
    expect(call[1]?.images).toEqual([{ type: "image", data: "AAA=", mimeType: "image/png" }]);
    expect(stripResponseModeReminder(call[0])).not.toContain("Cake response mode");
  });
  it("does not dispatch an accepted idle prompt after abort wins during preparation", async () => {
    const preparation = deferred();
    const { controller, session } = createFixture();
    const preparedController = createCakeSessionRuntimeTurnController({
      session,
      isDisposed: () => false,
      allowInputCommands: true,
      beforeIdleTurn: () => preparation.promise,
      withResponseRetries: (operation) => operation(),
      cancelResponseRetries: vi.fn(),
      recovery: { onUserInput: vi.fn(), onAbort: vi.fn(), awaitsContinuation: () => false },
      deliverTrackedUserMessage: (_content, _markdown, deliver) => deliver(),
      syncQueuedParts: vi.fn(),
      emitPart: vi.fn(),
      emitSnapshot: async () => undefined,
      emitSnapshotInBackground: vi.fn(),
    });

    const prompt = preparedController.prompt("Do work", "prompt", [], false, "turn-1");
    await preparedController.abort();
    preparation.resolve();

    await expect(prompt).rejects.toThrow("Session was aborted");
    expect(session.prompt).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("injects a hidden reminder only when the Project Session presentation changes", async () => {
    const { controller, session } = createFixture();
    const prompt = vi.mocked(session.prompt);

    await controller.prompt("Open this", "prompt", [], false, undefined, "vscode");
    await controller.prompt("Keep going", "prompt", [], false, undefined, "vscode");
    await controller.prompt("Summarize", "prompt", [], false, undefined, "normal");

    expect(prompt.mock.calls[0]?.[0]).toContain("entered embedded VS Code");
    expect(prompt.mock.calls[0]?.[0]).toContain("Open this");
    expect(prompt.mock.calls[1]?.[0]).toBe("Keep going");
    expect(prompt.mock.calls[2]?.[0]).toContain("returned to the normal conversation view");
    expect(prompt.mock.calls[2]?.[0]).toContain("Summarize");
  });

  it("keeps later compaction-held input visible and clearable while the first item runs", async () => {
    const delivery = deferred();
    const prompt = vi.fn(() => delivery.promise);
    const { controller, session } = createFixture({
      isStreaming: true,
      isCompacting: true,
      prompt,
    });

    await controller.prompt("First", "prompt", []);
    await controller.prompt("Second", "prompt", []);
    Object.assign(session, { isStreaming: false, isCompacting: false });
    controller.compactionEnded(false);
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));

    expect(await controller.listQueuedMessages()).toEqual({
      steering: [],
      followUp: ["Second"],
    });
    await expect(controller.clearQueue()).resolves.toEqual({
      steering: [],
      followUp: ["Second"],
    });
    delivery.resolve();
    await Promise.resolve();
    expect(session.followUp).not.toHaveBeenCalled();
  });

  it("rejects a correlated compaction-held turn when detached delivery fails", async () => {
    const { controller, session } = createFixture({
      isStreaming: true,
      isCompacting: true,
      prompt: vi.fn(async () => {
        throw new Error("delivery failed");
      }),
    });

    const accepted = controller.prompt("Do work", "prompt", [], false, "turn-1");
    Object.assign(session, { isStreaming: false, isCompacting: false });
    controller.compactionEnded(false);

    await expect(accepted).rejects.toThrow("delivery failed");
    expect(controller.executingTurnIds()).toEqual([]);
  });

  it("keeps compaction-held input queued without dispatching it when the session is aborted", async () => {
    const live = { followUp: [] as string[] };
    const { controller, session, syncQueuedParts, abortSettled } = createFixture({
      isStreaming: true,
      isCompacting: true,
      followUp: vi.fn(async (text: string) => {
        live.followUp.push(text);
        return "queued" as const;
      }),
      getFollowUpMessages: vi.fn(() => live.followUp),
      clearQueue: vi.fn(() => {
        const queued = { steering: [], followUp: [...live.followUp] };
        live.followUp = [];
        return queued;
      }),
    });

    const prompt = controller.prompt("Do work later", "prompt", [], false, "turn-1");
    await controller.abort();
    await abortSettled.promise;

    expect(session.prompt).not.toHaveBeenCalled();
    expect(session.followUp).toHaveBeenCalledWith("Do work later", []);
    expect(await controller.listQueuedMessages()).toEqual({
      steering: [],
      followUp: ["Do work later"],
    });
    expect(controller.compactionQueuedMessages()).toEqual([]);
    expect(syncQueuedParts).toHaveBeenCalledTimes(3);

    const [part] = controller.queuedParts();
    await controller.removeQueuedMessage(part!.id);
    await expect(prompt).rejects.toThrow("Queued input was canceled");
  });

  describe("per-item edits of Pi's queue", () => {
    const partIds = (steering: string[], followUp: string[], pending: string[] = []) =>
      projectQueuedMessages(steering, followUp, pending).map((part) => part.id);

    function createQueuedFixture(queue: { steering: string[]; followUp: string[] }) {
      const live = { steering: [...queue.steering], followUp: [...queue.followUp] };
      return createFixture({
        isStreaming: true,
        prompt: vi.fn(async (text: string, options?: { streamingBehavior?: string }) => {
          if (options?.streamingBehavior === "steer") live.steering.push(text);
          else if (options?.streamingBehavior === "followUp") live.followUp.push(text);
        }),
        steer: vi.fn(async (text: string) => {
          live.steering.push(text);
          return "queued" as const;
        }),
        followUp: vi.fn(async (text: string) => {
          live.followUp.push(text);
          return "queued" as const;
        }),
        getSteeringMessages: vi.fn(() => live.steering),
        getFollowUpMessages: vi.fn(() => live.followUp),
        clearQueue: vi.fn(() => {
          const cleared = { steering: [...live.steering], followUp: [...live.followUp] };
          live.steering = [];
          live.followUp = [];
          return cleared;
        }),
      });
    }

    it("aborts active work without dispatching or dropping the held queue", async () => {
      const { controller, session } = createQueuedFixture({
        steering: ["Change direction"],
        followUp: ["Do this next"],
      });

      await controller.abort();

      expect(session.abort).toHaveBeenCalledOnce();
      expect(session.prompt).not.toHaveBeenCalled();
      expect(await controller.listQueuedMessages()).toEqual({
        steering: ["Change direction"],
        followUp: ["Do this next"],
      });
    });

    it.each(["success", "failure"] as const)(
      "recovers from immediate abort/compact rejection, preserves queued correlations and sends after navigation %s",
      async (outcome) => {
        const cleanup = deferred();
        const navigation = deferred();
        const { controller, session, abortSettled } = createQueuedFixture({
          steering: [],
          followUp: [],
        });
        const first = controller.prompt("Keep first", "steer", [], false, "queued-1");
        const second = controller.prompt("Keep second", "follow-up", [], true, "queued-2");
        const firstCanceled = first.catch((error: Error) => error.message);
        const secondCanceled = second.catch((error: Error) => error.message);
        // Queue admission finishes while both completion promises stay pending.
        await controller.pendingMessages();
        const before = controller.queuedParts();
        Object.assign(session, {
          abort: vi.fn(async () => {
            await cleanup.promise;
            Object.assign(session, { isStreaming: false });
          }),
        });
        await controller.abort();
        const navigate = vi.fn(async () => {
          await navigation.promise;
          if (outcome === "failure") throw new Error("Navigation failed");
        });
        await expect(controller.withToolPruning(navigate)).rejects.toThrow(
          "Wait for the current operation before tool pruning",
        );
        expect(navigate).not.toHaveBeenCalled();
        expect(controller.cancellationPending()).toBe(true);
        expect(session.prompt).toHaveBeenCalledTimes(2);
        cleanup.resolve();
        await abortSettled.promise;
        expect(controller.queuedParts()).toEqual(before);
        const compacted = controller
          .withToolPruning(navigate)
          .catch((error: Error) => error.message);
        await expect(controller.withToolPruning(navigate)).rejects.toThrow(
          "Wait for the current operation before tool pruning",
        );
        expect(controller.toolPruningActive()).toBe(true);
        navigation.resolve();
        expect(await compacted).toBe(outcome === "failure" ? "Navigation failed" : undefined);
        expect(controller.toolPruningActive()).toBe(false);
        expect(controller.queuedParts()).toEqual(before);
        expect(session.prompt).toHaveBeenCalledTimes(2);
        expect(controller.executingTurnIds()).toEqual([]);
        // Compaction is not a new human turn and must not execute either queue lane.
        Object.assign(session, { prompt: vi.fn(async () => undefined) });
        await controller.prompt("New human input", "prompt", []);
        expect(session.prompt).toHaveBeenCalledOnce();
        expect(controller.queuedParts()).toEqual(before);
        await controller.clearQueue();
        expect(await firstCanceled).toBe("Queued input was canceled");
        expect(await secondCanceled).toBe("Queued input was canceled");
        controller.dispose();
      },
    );

    it("stops and sends only the selected queued item while preserving the rest", async () => {
      const { controller, session } = createQueuedFixture({
        steering: ["Send immediately"],
        followUp: ["Keep queued"],
      });
      const [selectedId] = partIds(["Send immediately"], ["Keep queued"]);

      await expect(controller.sendQueuedMessageNow(selectedId)).resolves.toEqual({
        queued: { steering: [], followUp: ["Keep queued"] },
        abortedTurnIds: [],
      });

      expect(session.abort).toHaveBeenCalledOnce();
      expect(vi.mocked(session.prompt).mock.calls).toEqual([
        ["Send immediately", expect.objectContaining({ source: "interactive" })],
      ]);
      expect(await controller.listQueuedMessages()).toEqual({
        steering: [],
        followUp: ["Keep queued"],
      });
    });

    it("waits for an admitted steering message so rapid third-enter delivery cannot miss it", async () => {
      const { controller, session } = createQueuedFixture({ steering: [], followUp: [] });

      const sendNow = controller.sendQueuedMessageNow();
      await Promise.resolve();
      await controller.prompt("Rapid steering", "steer", []);

      await expect(sendNow).resolves.toEqual({
        queued: { steering: [], followUp: [] },
        abortedTurnIds: [],
      });
      expect(vi.mocked(session.prompt).mock.calls.at(-1)).toEqual([
        "Rapid steering",
        expect.objectContaining({ source: "interactive" }),
      ]);
    });

    it("removes one held follow-up, re-queues the rest in order, and cancels its correlation", async () => {
      const { controller, session, syncQueuedParts } = createQueuedFixture({
        steering: ["Change direction"],
        followUp: ["Do this next"],
      });
      const tracked = controller.prompt("Then this", "follow-up", [], false, "turn-then");
      const [, , thenThisId] = partIds(["Change direction"], ["Do this next", "Then this"]);

      await expect(controller.removeQueuedMessage(thenThisId!)).resolves.toEqual({
        steering: ["Change direction"],
        followUp: ["Do this next"],
      });

      await expect(tracked).rejects.toThrow("Queued input was canceled");
      expect(session.clearQueue).toHaveBeenCalledOnce();
      expect(
        vi.mocked(session.prompt).mock.calls.map(([text, options]) => [text, options]),
      ).toEqual([["Then this", expect.objectContaining({ streamingBehavior: "followUp" })]]);
      expect(session.steer).toHaveBeenCalledWith("Change direction", []);
      expect(session.followUp).toHaveBeenCalledWith("Do this next", []);
      expect(syncQueuedParts).toHaveBeenCalled();
    });

    it("promotes one held follow-up to steering without touching other correlations", async () => {
      const { controller, session } = createQueuedFixture({ steering: [], followUp: [] });
      const tracked = controller.prompt("Do this next", "follow-up", [], false, "turn-next");
      await controller.prompt("Then this", "follow-up", []);
      const next = "Do this next",
        then = "Then this";
      const [doThisNextId] = partIds([], [next, then]);

      await expect(controller.steerQueuedMessage(doThisNextId!)).resolves.toEqual({
        steering: [next],
        followUp: [then],
      });

      expect(session.steer).toHaveBeenCalledWith(next, []);
      expect(session.followUp).toHaveBeenCalledWith(then, []);
      controller.consumeUserMessage(next);
      controller.settleTurn();
      await expect(tracked).resolves.toBeUndefined();
    });

    it.each(["steer", "follow-up"] as const)(
      "edits %s in place, retaining identity, references, reminders and completion",
      async (delivery) => {
        const { controller, session } = createQueuedFixture({ steering: [], followUp: [] });
        const attachments: Attachment[] = [
          { kind: "image", name: "diagram.png", mimeType: "image/png", data: "aW1hZ2U=" },
          { kind: "file", name: "source.ts", path: "/project/source.ts" },
        ];
        const first = controller.prompt(
          "First",
          delivery,
          attachments,
          true,
          "turn-first",
          "browser",
          "voice",
        );
        await controller.prompt("Second", delivery, []);
        const before = controller.queuedParts().filter((part) => part.kind === "text");
        const original = before[0]!;
        await controller.updateQueuedMessage(original.id, "Revised");
        const after = controller.queuedParts().filter((part) => part.kind === "text");
        expect(after.map((part) => part.text)).toEqual(["Revised", "Second"]);
        expect(after[0]).toMatchObject({
          deliveryState: delivery === "steer" ? "steering" : "queued",
          queuedInput: { ...original.queuedInput!, text: "Revised" },
        });
        expect(controller.pendingRecoveryInputs()[0]).toMatchObject({
          turnId: "turn-first",
          delivery,
          text: "Revised",
        });
        const content = (
          delivery === "steer" ? session.getSteeringMessages() : session.getFollowUpMessages()
        )[0]!;
        expect(content).toContain("embedded browser");
        expect(content).toContain("source.ts");
        expect(content).toContain(responseModeReminders.voice);
        expect(controller.consumeUserMessage(content)).toBe("turn-first");
        controller.settleTurn();
        await expect(first).resolves.toBeUndefined();
        expect(session.abort).not.toHaveBeenCalled();
      },
    );

    it("preserves user-carried context when editing a compaction-held input", async () => {
      const { controller, session } = createFixture({ isCompacting: true });
      const text = "First\n\nKeep workflow context";
      const internal = { _tag: "UserWithReminders" as const, text, userText: "First", notices: [] };
      const pending = controller.prompt(
        text,
        "follow-up",
        [],
        true,
        "held",
        undefined,
        undefined,
        internal,
      );
      await vi.waitFor(() => expect(controller.queuedParts().length).toBeGreaterThan(0));
      const row = controller.queuedParts().find((part) => part.kind === "text")!;
      await controller.updateQueuedMessage(row.id, "Revised");
      expect(controller.queuedParts()).toContainEqual(
        expect.objectContaining({
          text: "Revised",
          queuedInput: expect.objectContaining({ turnId: "held", text: "Revised" }),
        }),
      );
      expect(controller.pendingRecoveryInputs()).toEqual([
        {
          turnId: "held",
          delivery: "follow-up",
          text: "Revised\n\nKeep workflow context",
          internal: { ...internal, text: "Revised\n\nKeep workflow context", userText: "Revised" },
        },
      ]);
      expect(session.prompt).not.toHaveBeenCalled();
      expect(session.abort).not.toHaveBeenCalled();
      await controller.clearQueue();
      await expect(pending).rejects.toBeInstanceOf(TurnCanceledError);
    });

    it("reorders by stable identity with exact lane positions and preserves payload correlation", async () => {
      const { controller, session } = createQueuedFixture({ steering: [], followUp: [] });
      const attachment = {
        kind: "image" as const,
        name: "diagram.png",
        mimeType: "image/png",
        data: "aW1hZ2U=",
      };
      const first = controller.prompt("First", "follow-up", [attachment], false, "turn-first");
      await controller.prompt("Second", "follow-up", []);

      const initial = await controller.pendingMessages();
      expect(
        initial.items.map(({ lane, position, state, text }) => ({ lane, position, state, text })),
      ).toEqual([
        {
          lane: "follow-up",
          position: 1,
          state: "queued",
          text: expect.stringContaining("First"),
        },
        { lane: "follow-up", position: 2, state: "queued", text: "Second" },
      ]);
      const firstId = initial.items[0]!.itemId;
      expect(initial.items.map((item) => item.partId)).toEqual(
        partIds([], [...session.getFollowUpMessages()]),
      );

      const reordered = await controller.reorderPendingMessage({
        itemId: firstId,
        position: 2,
      });
      expect(reordered.items).toEqual([
        expect.objectContaining({ lane: "follow-up", position: 1, text: "Second" }),
        expect.objectContaining({ itemId: firstId, lane: "follow-up", position: 2 }),
      ]);
      expect(vi.mocked(session.followUp).mock.calls.at(-1)).toEqual([
        expect.stringContaining("First"),
        [expect.objectContaining({ data: "aW1hZ2U=" })],
      ]);

      const firstContent = vi.mocked(session.prompt).mock.calls[0]![0] as string;
      controller.consumeUserMessage(firstContent);
      controller.settleTurn();
      await expect(first).resolves.toBeUndefined();
    });

    it("projects cross-session queue metadata without exposing the routing envelope as text", async () => {
      const encoded = encodeCrossSessionMessage("Review the API", {
        version: 1,
        messageId: "f6debbbd-ced1-4a12-b0f7-fb60c292c623",
        threadId: "8358c2b7-bd3c-42ee-9fec-fcb726b66c18",
        sequence: 1,
        expectsResponse: true,
        context: { usedTokens: 81_000, windowTokens: 128_000 },
        sender: {
          kind: "project-session",
          sessionId: "source-session",
          title: "Review",
        },
      });
      const { controller } = createQueuedFixture({ steering: [], followUp: [encoded] });

      expect((await controller.pendingMessages()).items).toEqual([
        expect.objectContaining({
          lane: "follow-up",
          position: 1,
          text: "Review the API",
          crossSession: expect.objectContaining({
            messageId: "f6debbbd-ced1-4a12-b0f7-fb60c292c623",
            context: { usedTokens: 81_000, windowTokens: 128_000 },
          }),
        }),
      ]);
    });

    it("rejects stale identities and out-of-range positions without changing Pi's queue", async () => {
      const { controller, session } = createQueuedFixture({
        steering: [],
        followUp: ["Do this next"],
      });
      const [item] = (await controller.pendingMessages()).items;
      await expect(
        controller.reorderPendingMessage({
          itemId: item!.itemId,
          position: 3,
        }),
      ).rejects.toThrow("outside the follow-up lane");
      await expect(
        controller.reorderPendingMessage({
          itemId: "00000000-0000-4000-8000-000000000000",
          position: 1,
        }),
      ).rejects.toThrow("no longer exists");
      expect(session.clearQueue).not.toHaveBeenCalled();
    });

    it("leaves the queue untouched for an unknown part id", async () => {
      const { controller, session } = createQueuedFixture({
        steering: [],
        followUp: ["Do this next"],
      });

      await expect(controller.removeQueuedMessage("queued-follow-up-missing-1")).rejects.toThrow(
        "no longer available",
      );
      expect(await controller.listQueuedMessages()).toEqual({
        steering: [],
        followUp: ["Do this next"],
      });
      expect(session.clearQueue).not.toHaveBeenCalled();
      expect(session.prompt).not.toHaveBeenCalled();
    });

    it("edits compaction-held input in place", async () => {
      const { controller, session } = createFixture({ isStreaming: true, isCompacting: true });
      const removed = controller.prompt("Drop me", "prompt", [], false, "turn-drop");
      await controller.prompt("Steer me", "prompt", []);
      const [dropId, steerId] = partIds([], ["Drop me", "Steer me"]);
      expect((await controller.pendingMessages()).items).toEqual([
        expect.objectContaining({
          partId: dropId,
          lane: "follow-up",
          position: 1,
          state: "compaction-held",
          text: "Drop me",
        }),
        expect.objectContaining({
          lane: "follow-up",
          position: 2,
          partId: steerId,
          state: "compaction-held",
          text: "Steer me",
        }),
      ]);

      await expect(controller.removeQueuedMessage(dropId!)).resolves.toEqual({
        steering: [],
        followUp: ["Steer me"],
      });
      await expect(removed).rejects.toThrow("Queued input was canceled");

      await expect(controller.steerQueuedMessage(steerId!)).resolves.toEqual({
        steering: ["Steer me"],
        followUp: [],
      });
      expect(session.prompt).not.toHaveBeenCalled();
    });

    it("keeps sender-neutral order through mixed compaction queues, promotion, and cancellation", async () => {
      const { controller, session } = createQueuedFixture({
        steering: ["Live steer"],
        followUp: ["Live queued"],
      });
      Object.assign(session, { isCompacting: true });
      await controller.prompt("Held steer", "steer", []);
      await controller.prompt("Held queued", "follow-up", []);
      const initial = (await controller.pendingMessages()).items;
      const held = initial.find((item) => item.text === "Held queued")!;
      await controller.reorderPendingMessage({ itemId: held.itemId, position: 1 });
      expect((await controller.pendingMessages()).items.map((item) => item.text)).toEqual([
        "Live steer",
        "Held steer",
        "Held queued",
        "Live queued",
      ]);
      const queued = (await controller.pendingMessages()).items.find(
        (item) => item.text === "Live queued",
      )!;
      await controller.steerQueuedMessage(queued.partId!);
      expect((await controller.pendingMessages()).items.map((item) => item.text)).toEqual([
        "Live steer",
        "Held steer",
        "Live queued",
        "Held queued",
      ]);
      const steer = (await controller.pendingMessages()).items.find(
        (item) => item.text === "Held steer",
      )!;
      await controller.removeQueuedMessage(steer.partId!);
      expect(
        controller
          .queuedParts()
          .map((part) => part.kind === "text" && [part.text, part.deliveryState]),
      ).toEqual([
        ["Live steer", "steering"],
        ["Live queued", "steering"],
        ["Held queued", "queued"],
      ]);
      expect(
        (await controller.pendingMessages()).items.find((item) => item.text === "Held queued")!
          .itemId,
      ).toBe(held.itemId);
    });

    it("preserves payload identity through synchronous Pi queue-update callbacks during reorder", async () => {
      const { controller, session } = createQueuedFixture({ steering: [], followUp: [] });
      const attachment = {
        kind: "image" as const,
        name: "image.png",
        mimeType: "image/png",
        data: "aW1hZ2U=",
      };
      await controller.prompt("First", "follow-up", [attachment], true);
      await controller.prompt("Second", "follow-up", []);
      const first = (await controller.pendingMessages()).items[0]!;
      const clearQueue = session.clearQueue.bind(session);
      session.clearQueue = vi.fn(() => {
        const result = clearQueue();
        controller.queuedParts();
        return result;
      });
      const followUp = session.followUp.bind(session);
      session.followUp = vi.fn(async (text, images, options) => {
        const result = await followUp(text, images, options);
        controller.queuedParts();
        return result;
      });
      await controller.reorderPendingMessage({ itemId: first.itemId, position: 2 });
      expect(controller.queuedParts().at(-1)).toMatchObject({
        text: "First",
        queuedInput: {
          itemId: first.itemId,
          text: "First",
          attachments: [attachment],
          renderUserMessageAsMarkdown: true,
        },
      });
    });

    it("keeps admission identity through identical inputs, compaction-held promotion, and synchronous lane replacement", async () => {
      const { controller, session, syncQueuedParts } = createQueuedFixture({
        steering: [],
        followUp: [],
      });
      await controller.prompt("Same", "follow-up", []);
      Object.assign(session, { isCompacting: true });
      const turnId = "10000000-0000-4000-8000-000000000001";
      const completed = controller
        .prompt("Same", "follow-up", [], false, turnId)
        .catch((error) => error);
      const newest = controller.queuedParts().at(-1)!;
      expect(newest).toMatchObject({ queuedInput: { turnId } });
      const clearQueue = session.clearQueue.bind(session);
      session.clearQueue = vi.fn(() => {
        const result = clearQueue();
        expect(
          controller
            .queuedParts()
            .some((part) => part.kind === "text" && part.queuedInput?.turnId === turnId),
        ).toBe(true);
        return result;
      });
      await controller.steerQueuedMessage(newest.id);
      expect(syncQueuedParts).toHaveBeenCalled();
      expect(controller.queuedParts()[0]).toMatchObject({
        deliveryState: "steering",
        queuedInput: { turnId },
      });
      // Transfer the held input to the live SDK queue, preserving the same receipt.
      Object.assign(session, { isCompacting: false });
      const item = (await controller.pendingMessages()).items.find(
        (entry) => entry.lane === "steering",
      )!;
      await controller.reorderPendingMessage({ itemId: item.itemId, position: 1 });
      expect(controller.queuedParts()[0]).toMatchObject({
        deliveryState: "steering",
        queuedInput: { turnId },
      });
      expect(controller.queuedParts()[1]).toMatchObject({ text: "Same", deliveryState: "queued" });
      controller.dispose();
      expect(await completed).toBeInstanceOf(TurnCanceledError);
    });

    it("keeps Send Now selection and siblings visible to a second Stop during handoff", async () => {
      const started = deferred();
      const release = deferred();
      const { controller, session } = createQueuedFixture({
        steering: [],
        followUp: ["Selected", "Other"],
      });
      session.abort = vi
        .fn()
        .mockImplementationOnce(async () => {
          started.resolve();
          await release.promise;
        })
        .mockResolvedValue(undefined);
      const sending = controller.sendQueuedMessageNow(
        (await controller.pendingMessages()).items[0]!.partId,
      );
      await started.promise;
      await controller.abort();
      release.resolve();
      await expect(sending).rejects.toBeInstanceOf(TurnCanceledError);
      await controller.waitForStop();
      expect((await controller.listQueuedMessages()).followUp).toEqual(["Selected", "Other"]);
      expect(session.prompt).not.toHaveBeenCalled();
    });

    it("marks only send-now's interruption as an intentional handoff", async () => {
      const { controller, session } = createQueuedFixture({ steering: [], followUp: ["Next"] });
      const handoffs: boolean[] = [];
      session.abort = vi.fn(async () => {
        handoffs.push(controller.handoffActive());
      });
      await controller.sendQueuedMessageNow((await controller.pendingMessages()).items[0]!.partId);
      expect(controller.handoffActive()).toBe(false);
      await controller.abort();
      expect(handoffs).toEqual([true, false]);
    });
  });
});
