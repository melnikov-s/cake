import { Schema } from "effect";
import type { RuntimeOperationApi } from "../../../contracts/agent/cake-operation-api";
import type {
  CurrentSessionControl,
  SessionReferenceControl,
} from "../../../contracts/agent/cake-operation-options";
import type { CrossSessionContextSnapshot } from "../../../contracts/conversations/cross-session-message";
import { promptFilesSchema } from "../../../contracts/conversations/prompt-files";
import type { JsonValue } from "../../../contracts/serialization/json-contract";

/** Caller identity, reference projection and family routing come from Cake, never from tool input. */
export function sessionOperationControls(
  options: {
    currentSessionControl?: CurrentSessionControl;
    sessionReferences?: SessionReferenceControl;
  },
  resolveModelSelection: RuntimeOperationApi["resolveModelSelection"],
  currentContextSnapshot: () => CrossSessionContextSnapshot,
  recordResult?: (value: JsonValue) => Promise<JsonValue>,
): Pick<
  RuntimeOperationApi,
  | "resolveModelSelection"
  | "createSession"
  | "createDraftSession"
  | "createChildSession"
  | "pendingMessages"
  | "reorderPendingMessage"
  | "mergeSession"
  | "discardSession"
  | "invokeAppControl"
> {
  const resolveTarget = (reference: string, signal: AbortSignal) => {
    if (options.sessionReferences) return options.sessionReferences.resolve(reference, signal);
    if (/^s:/i.test(reference))
      return Promise.reject(
        new Error("Session reference resolution is unavailable in this runtime"),
      );
    return Promise.resolve(reference);
  };

  return {
    resolveModelSelection,
    async createSession(input, signal) {
      if (!options.currentSessionControl?.createSession)
        throw new Error("This Cake runtime cannot create project sessions");
      return options.currentSessionControl.createSession(
        { ...input, model: resolveModelSelection(input.model) },
        signal,
      );
    },
    async createDraftSession(input, signal) {
      if (!options.currentSessionControl?.createDraftSession)
        throw new Error("This Cake runtime cannot create project draft sessions");
      return options.currentSessionControl.createDraftSession(
        { ...input, model: resolveModelSelection(input.model) },
        signal,
      );
    },
    async createChildSession(input, requestId, signal) {
      if (!options.currentSessionControl?.createChildSession)
        throw new Error("This Project Session cannot create child sessions");
      return options.currentSessionControl.createChildSession(
        {
          requestId: input.requestId ?? requestId,
          title: input.title,
          assignment: input.assignment,
          resultDelivery: input.resultDelivery,
          open: input.open,
          model: resolveModelSelection(input.model),
          ...(input.worktreeName === undefined ? null : { worktreeName: input.worktreeName }),
          senderContext: currentContextSnapshot(),
        },
        signal,
      );
    },
    async pendingMessages(sessionId, signal) {
      const pending = options.currentSessionControl?.pendingMessages;
      if (!pending) throw new Error("Project Session queues are unavailable in this runtime");
      return pending(await resolveTarget(sessionId, signal), signal);
    },
    async reorderPendingMessage(sessionId, input, signal) {
      const reorder = options.currentSessionControl?.reorderPendingMessage;
      if (!reorder) throw new Error("Project Session queues are unavailable in this runtime");
      return reorder(await resolveTarget(sessionId, signal), input, signal);
    },
    async mergeSession(targetSessionId, signal) {
      const merge = options.currentSessionControl?.mergeSession;
      if (!merge) throw new Error("Managed Worktree merge is unavailable in this runtime");
      return merge(
        targetSessionId === undefined ? undefined : await resolveTarget(targetSessionId, signal),
        signal,
      );
    },
    async discardSession(targetSessionId, keepBranch, signal) {
      const discard = options.currentSessionControl?.discardSession;
      if (!discard) throw new Error("Managed Worktree discard is unavailable in this runtime");
      return discard(
        targetSessionId === undefined ? undefined : await resolveTarget(targetSessionId, signal),
        keepBranch,
        signal,
      );
    },
    async invokeAppControl(command, input, signal, sourceEntryId, toolCallId) {
      if (
        (command === "sessions.send" || command === "sessions.reply") &&
        input.promptFiles !== undefined
      ) {
        const { promptFiles, ...rest } = input;
        const paths = Schema.decodeUnknownSync(promptFilesSchema)(promptFiles);
        const capture = options.currentSessionControl?.snapshotPromptFiles;
        if (!capture) throw new Error("Prompt files are unavailable in this runtime");
        const text = await capture(
          Schema.decodeUnknownSync(Schema.String)(input.text),
          paths,
          signal,
        );
        input = { ...rest, text };
      }
      if (
        Schema.is(Schema.String)(input.sessionId) &&
        !(command === "sessions.send" && input.sessionId === "parent")
      )
        input = { ...input, sessionId: await resolveTarget(input.sessionId, signal) };
      const familyResult =
        command === "sessions.send" || command === "sessions.reply"
          ? await options.currentSessionControl?.routeFamilyMessage?.(
              command,
              input,
              signal,
              currentContextSnapshot(),
              sourceEntryId,
            )
          : undefined;
      let result = familyResult;
      if (result === undefined) {
        const invoke = options.currentSessionControl?.invokeAppControl;
        if (!invoke) throw new Error("Cross-session Cake controls are unavailable in this runtime");
        result = await invoke(command, input, signal, sourceEntryId, toolCallId);
      }
      return recordResult ? recordResult(result) : result;
    },
  };
}
