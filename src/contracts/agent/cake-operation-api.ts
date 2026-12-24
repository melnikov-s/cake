import type { LoadWidgetTemplate } from "../widgets/widget-template";
import type { ResultDelivery } from "../conversations/result-delivery";
import type { ChildSessionAssignment } from "../project-sessions/child-session-assignment";
import type {
  CakeModelSelection,
  ExplicitCakeModelSelection,
  CakeModelLaunch,
} from "../model-presets/cake-model-selection";
import type { JsonObject, JsonValue } from "../serialization/json-contract";
import type {
  PiPendingMessages,
  PiPendingMessageReorder,
} from "../conversations/pending-message-data";
import type { ProjectSessionCreateInput } from "../project-sessions/agent-session-create";
import type { CakeOperationHost } from "./cake-operation-context";
import type { NonChatModelType } from "../models/non-chat-model-data";
import type { CakeOperationDefinition } from "./cake-operation";

export interface RuntimeOperationApi {
  info(): Promise<JsonValue>;
  usage(): JsonValue;
  contextStatus(): JsonValue;
  compact(instructions?: string): Promise<JsonValue>;
  rename(title: string): Promise<JsonValue>;
  createSession(input: ProjectSessionCreateInput, signal: AbortSignal): Promise<JsonValue>;
  createDraftSession(
    input: { name: string; initialPrompt: string; model?: CakeModelSelection },
    signal: AbortSignal,
  ): Promise<JsonValue>;
  createChildSession(
    input: {
      title: string;
      requestId?: string;
      assignment: ChildSessionAssignment;
      model?: CakeModelSelection;
      resultDelivery?: ResultDelivery;
      open: boolean;
      worktreeName?: string;
    },
    requestId: string,
    signal: AbortSignal,
  ): Promise<JsonValue>;
  forkSession(input: {
    entryId?: string;
    prompt?: string;
    title?: string;
    resolveSource: boolean;
    open: boolean;
    destinationWorkingDirectory?: string;
  }): Promise<JsonValue>;
  invokeAppControl(
    command: string,
    input: JsonObject,
    signal: AbortSignal,
    sourceEntryId?: string,
    toolCallId?: string,
  ): Promise<JsonValue>;
  pendingMessages(sessionId: string, signal: AbortSignal): Promise<PiPendingMessages>;
  reorderPendingMessage(
    sessionId: string,
    input: typeof PiPendingMessageReorder.Type,
    signal: AbortSignal,
  ): Promise<PiPendingMessages>;
  mergeSession(targetSessionId: string | undefined, signal: AbortSignal): Promise<JsonValue>;
  discardSession(
    targetSessionId: string | undefined,
    keepBranch: boolean,
    signal: AbortSignal,
  ): Promise<JsonValue>;
  resolveModelSelection(
    selection: CakeModelSelection | undefined,
    launch?: CakeModelLaunch,
  ): ExplicitCakeModelSelection;
  setModel(model: CakeModelSelection): Promise<JsonValue>;
  setResolved(resolved: boolean): Promise<JsonValue>;
}

/** Optional native transcript hooks are granted only by supporting integrations. */
export type ProjectCakeOperations = (bridge: {
  host?: CakeOperationHost;
  resolveWidgetTemplate?: LoadWidgetTemplate;
  api(): RuntimeOperationApi;
  sessionId(): string | undefined;
  getAvailableOfType?(
    type: NonChatModelType,
    filter: undefined,
    options: { signal: AbortSignal },
  ): Promise<ReadonlyArray<{ provider: string; id: string }>>;
  publishSnapshot?(): Promise<void>;
}) => CakeOperationDefinition[];

export type CoordinatorCakeOperations = (
  bridge: {
    host?: CakeOperationHost;
    publishSnapshot?(): Promise<void>;
    sessionId: string;
    resolveModel(
      selection: CakeModelSelection | undefined,
      launch?: CakeModelLaunch,
    ): ExplicitCakeModelSelection;
    info(): Promise<JsonValue>;
    usage(): Promise<JsonValue>;
    contextStatus(): Promise<JsonValue>;
    compact(): Promise<JsonValue>;
    setModel(model: ExplicitCakeModelSelection): Promise<void>;
  },
  access?: { readonly fullControl: true },
) => CakeOperationDefinition[];
