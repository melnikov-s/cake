import { Effect, Struct } from "effect";
import type {
  MemoryRecallStarted,
  MemoryLookup,
} from "../../contracts/cake-chats/chat-memory-operations";
import type { UiPart, UtilityModel } from "../../contracts/conversations/session-contract";
import { SubagentError, SubagentHandleId } from "../../contracts/subagents/subagent-data";
import type { SubagentRecord } from "../../services/storage/SubagentStorage";
import { jobResult, runBackgroundJob } from "./backgroundJobs";
import { asSubagentError as asError } from "./subagent-error-message";
import { completeHandle, jsonValue } from "./subagentCompletion";
import { checkpoint, mutateHandle } from "./subagentHandleState";
import type { SubagentParentRuntime } from "./subagentTaskPreparation";

/**
 * Questions to a chat's memory that are answered in the background. The chat's memory does
 * the work, and not a private session. A lookup only reads, so after a restart it can simply run again.
 */

const textPart = (role: "user" | "assistant", text: string) =>
  jsonValue({
    id: role === "user" ? "lookup-question" : "lookup-answer",
    kind: "text",
    role,
    text,
    status: "complete",
  } satisfies UiPart);
export const questionPart = (question: string) => textPart("user", question);

const run = (
  record: SubagentRecord,
  lookup: MemoryLookup,
  parent: SubagentParentRuntime,
  activate?: Effect.Effect<void>,
) => {
  const { handleId, resolvedModel } = record;
  const question = questionPart(record.task);
  return runBackgroundJob({
    record,
    parent,
    // Only its directories are used. There is no session to open with it.
    runtimeOptions: {
      profile: { _tag: "SubagentSession" },
      runtime: { ...parent.options.runtime, sessionId: record.privateSessionId },
    },
    parts: [question],
    stopped: "The lookup was stopped.",
    ...(activate ? { activate } : null),
    work: Effect.fn("MemoryLookups.answer")(function* (chat) {
      if (!chat.lookUp)
        return yield* new SubagentError({
          operation: "lookUp",
          message: "This chat has no memory to look things up in.",
        });
      yield* mutateHandle(handleId, (current) => ({ ...current, status: "running" }));
      yield* checkpoint(handleId);
      const { provider, modelId, thinkingLevel } = resolvedModel;
      const text = yield* chat
        .lookUp(lookup, { provider, modelId, thinkingLevel })
        .pipe(asError("lookUp"));
      yield* completeHandle(handleId, {
        ...jobResult(record),
        status: "complete",
        parts: [question, textPart("assistant", text)],
      });
    }),
  });
};

export const startLookup = Effect.fn("MemoryLookups.start")(function* (
  lookup: MemoryLookup,
  model: UtilityModel,
  parent: SubagentParentRuntime,
  anchorPartId = `subagent-${crypto.randomUUID()}`,
) {
  const { parentSessionId, workingDirectory, options } = parent;
  const handleId = SubagentHandleId.make(crypto.randomUUID());
  yield* run(
    {
      handleId,
      privateSessionId: crypto.randomUUID(),
      privateSessionDirectory: options.runtime.sessionDir,
      parentSessionId,
      parentProfile: "CakeChatSession",
      parentWorkingDirectory: workingDirectory,
      parentSessionDirectory: options.runtime.sessionDir,
      anchorPartId,
      workingDirectory,
      task: lookup.question.question,
      allowMutations: false,
      resolvedModel: {
        ...Struct.pick(model, ["provider", "modelId", "thinkingLevel"]),
        requested: "exact",
        source: "exact",
        fallbacks: [],
      },
      fastMode: false,
      tools: [],
      inputReferences: [],
      messageReferences: [],
      continuation: "resume",
      notifyOnCompletion: true,
      completionId: crypto.randomUUID(),
      completionDisposition: "pending",
      status: "queued",
      pendingInputs: [],
      lookup,
    },
    lookup,
    parent,
  );
  return { status: "started", handleId } satisfies MemoryRecallStarted;
});

/** Delivers what a restart interrupted. An answer that got lost is looked up again. */
export const resumeLookup = (
  record: SubagentRecord,
  lookup: MemoryLookup,
  parent: SubagentParentRuntime,
  activate: Effect.Effect<void>,
) => run(record, lookup, parent, activate);
