import { ProjectChatTopic } from "../../contracts/cake-chats/project-chat-topic";
import { ProjectChatRecoveryRequest } from "../../contracts/cake-chats/project-chat-recovery";
import { Effect, Schema } from "effect";
import { CakeChatMemoryHealRequest } from "../../contracts/cake-chats/memory-heal";
import { SessionChatConfiguration } from "../../contracts/conversations/conversation-data";
import { PiPendingMessageReorder } from "../../contracts/conversations/pending-message-data";
import { ConversationResponseMode } from "../../contracts/conversations/response-mode-reminders";
import {
  attachmentSchema,
  piSettingUpdateSchema,
  thinkingLevelSchema,
} from "../../contracts/conversations/session-contract";
import { SessionInspectionQuery } from "../../contracts/conversations/session-query-data";
import { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import type { IntegrationSession, Json } from "../../integration-sdk";
import type { IntegrationAction } from "../integrations/actions";
import type { CakeSessionHandle, SessionRuntimeError } from "../integrations/CakeSessionRuntimes";
import { piJson } from "./integration-projection";
import { SideChatHistoryImport } from "./side-chat-history";

const string = Schema.decodeUnknownSync(Schema.String);
const boolean = Schema.decodeUnknownSync(Schema.Boolean);
const object = Schema.decodeUnknownSync(Schema.JsonObject);
const navigate = Schema.decodeUnknownSync(
  Schema.Struct({
    summarize: Schema.Boolean,
    customInstructions: Schema.optionalKey(Schema.String),
  }),
);
const attachments = Schema.decodeUnknownSync(Schema.Array(attachmentSchema));
const optional = <A>(decode: (value: Json) => A, value: Json | undefined) =>
  value == null ? undefined : decode(value);

/** Only these application commands can reach native operations. In particular,
 * an extension cannot dynamically address arbitrary properties of the runtime. */
export function piActions(handle: CakeSessionHandle) {
  type Action = (args: readonly Json[]) => Effect.Effect<unknown, SessionRuntimeError> | undefined;
  const actions = {
    switchModel: ([configuration, after]) => {
      const model = Schema.decodeUnknownSync(SessionChatConfiguration)(configuration);
      if (model.integration !== undefined && model.integration !== "pi")
        throw new Error("Changing a session's integration requires a new session");
      return handle.switchModel(model, optional(string, after));
    },
    modelSwitchStatus: handle.modelSwitchStatus,
    exportSideChatHistory: handle.exportSideChatHistory,
    importSideChatHistory: ([value]) =>
      handle.importSideChatHistory(Schema.decodeUnknownSync(SideChatHistoryImport)(value)),
    currentTurnIds: handle.currentTurnIds,
    admittedDigestIds: () => handle.admittedDigestIds?.() ?? Effect.succeed([]),
    cancelScheduledInput: ([id]) => handle.cancelScheduledInput?.(string(id)),
    scheduledInputReceipt: ([id]) => handle.scheduledInputReceipt?.(string(id)),
    hasAdmittedInput: ([id]) => handle.hasAdmittedInput?.(string(id)) ?? Effect.succeed(false),
    reorderPendingMessage: ([value]) =>
      handle.reorderPendingMessage(Schema.decodeUnknownSync(PiPendingMessageReorder)(value)),
    clearQueue: handle.clearQueue,
    cancelSteering: handle.cancelSteering,
    steerQueuedMessage: ([id]) => handle.steerQueuedMessage(string(id)),
    sendQueuedMessageNow: ([id]) => handle.sendQueuedMessageNow(optional(string, id)),
    editMessage: ([id, text, files, markdown, presentation, response]) =>
      handle.editMessage(
        string(id),
        string(text),
        attachments(files),
        boolean(markdown),
        optional(Schema.decodeUnknownSync(ProjectSessionPresentationMode), presentation),
        optional(Schema.decodeUnknownSync(ConversationResponseMode), response),
      ),
    ...(handle.projectChatSections ? { projectChatSections: handle.projectChatSections } : null),
    convertTopic: ([topic]) =>
      handle.convertTopic?.(Schema.decodeUnknownSync(ProjectChatTopic)(topic)),
    ...(handle.resolveProjectChatRecovery
      ? {
          resolveProjectChatRecovery: ([request]) =>
            handle.resolveProjectChatRecovery?.(
              Schema.decodeUnknownSync(ProjectChatRecoveryRequest)(request),
            ),
        }
      : null),
    setUserMessageMarkdown: ([id, markdown]) =>
      handle.setUserMessageMarkdown(string(id), boolean(markdown)),
    queueCommand: ([command]) => handle.queueCommand(string(command)),
    inspectSession: ([query]) =>
      handle.inspectSession(Schema.decodeUnknownSync(SessionInspectionQuery)(query)),
    executeCommand: ([command, args]) => handle.executeCommand(string(command), string(args)),
    setModel: ([provider, model]) => handle.setModel(string(provider), string(model)),
    setFastMode: ([enabled]) => handle.setFastMode(boolean(enabled)),
    setThinkingLevel: ([level]) =>
      handle.setThinkingLevel(Schema.decodeUnknownSync(thinkingLevelSchema)(level)),
    setRuntimeSetting: ([setting]) =>
      handle.setPiSetting(Schema.decodeUnknownSync(piSettingUpdateSchema)(setting)),
    navigate: ([id, options]) => handle.navigate(string(id), navigate(options)),
    compact: ([instructions]) => handle.compact(optional(string, instructions)),
    compactMemory: handle.compactMemory,
    retryMemory: handle.retryMemory,
    memoryHeal: ([request]) =>
      handle.memoryHeal(Schema.decodeUnknownSync(CakeChatMemoryHealRequest)(request)),
    trimMemoryContext: ([drop]) => handle.trimMemoryContext(boolean(drop)),
    compactIfIdle: ([instructions]) => handle.compactIfIdle(optional(string, instructions)),
    toolPruneIfIdle: handle.toolPruneIfIdle,
    rename: ([name, onlyIfUnnamed]) =>
      handle.rename(string(name), optional(boolean, onlyIfUnnamed)),
    toolPrune: ([id]) => handle.toolPrune(string(id)),
    reviewParentContext: handle.reviewParentContext,
    notifySubagentCompletion: ([result, id]) =>
      handle.notifySubagentCompletion(
        Schema.decodeUnknownSync(Schema.Json)(result),
        optional(string, id),
      ),
    reload: handle.reload,
    publishSessionChanged: handle.publishSessionChanged,
    callCakeOperation: ([command, input]) =>
      handle.callCakeOperation(string(command), object(input)),
    callCakeTool: ([command, input]) => handle.callCakeTool(string(command), object(input)),
    dispatchExtensionCompanionAction: ([id, action, value]) =>
      handle.dispatchExtensionCompanionAction(
        string(id),
        string(action),
        Schema.decodeUnknownSync(Schema.Json)(value),
      ),
  } satisfies Partial<Record<IntegrationAction, Action>>;
  const isAction = (operation: string): operation is keyof typeof actions =>
    Object.hasOwn(actions, operation);
  const invoke: NonNullable<IntegrationSession["invoke"]> = async (operation, args, signal) => {
    const action: Action | undefined = isAction(operation) ? actions[operation] : undefined;
    const effect = action?.(args);
    if (!effect) throw new Error(`Unavailable Pi action: ${operation}`);
    const result = await Effect.runPromise(effect, { signal });
    return result === undefined ? undefined : piJson(result);
  };
  return { invoke, extensions: Object.keys(actions) };
}
