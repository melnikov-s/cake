import type { PresetContext } from "../../../contracts/model-presets/preset-context";
import type {
  AgentSession,
  SettingsManager,
  SlashCommandInfo,
} from "@earendil-works/pi-coding-agent";
import { Option, Schema } from "effect";
import type {
  CompatibilityCatalog,
  ExtensionUiState,
  ModelOption,
  PiSettings,
  ConversationSnapshot,
  UiPart,
} from "../../../contracts/conversations/session-contract";
import {
  builtinSlashCommands,
  slashCommandSchema,
} from "../../../contracts/conversations/session-contract";
import { supportsFastMode } from "../fast-mode";
import { projectConversationDisplay } from "./conversation-display-projection";
import { projectTree } from "./session-projection";
import {
  projectRuntimeSystemPrompt,
  runtimeSystemTools,
  withoutRuntimeSystemPrompt,
} from "./system-context-projection";
import { projectPiSettings } from "./settings-translation";

export interface CakeSessionRuntimeSnapshotInput {
  readonly workspacePath: string;
  readonly sessionId: string;
  readonly sessionListed: boolean;
  readonly auxiliary: boolean;
  readonly reportOnly?: boolean;
  readonly session: AgentSession;
  readonly settingsManager: SettingsManager;
  readonly models: ModelOption[];
  readonly streamingParts: readonly UiPart[];
  readonly externalStreaming?: boolean;
  readonly queuedParts: readonly UiPart[];
  readonly transientParts: readonly UiPart[];
  readonly fastMode: boolean;
  readonly preset?: PresetContext;
  readonly commands: readonly SlashCommandInfo[];
  readonly slashCommands: readonly string[] | undefined;
  readonly usage: ConversationSnapshot["usage"];
  readonly compatibility: CompatibilityCatalog;
  readonly extensionUi: ExtensionUiState;
  readonly diagnostics: readonly string[];
  readonly reloadPending: boolean;
}

export function projectCakeSessionRuntimeSnapshot(
  input: CakeSessionRuntimeSnapshotInput,
): ConversationSnapshot {
  const { session, settingsManager } = input;
  const branchParts = projectConversationDisplay(session.sessionManager, {
    live: session.isStreaming || input.externalStreaming,
  });
  const tools = runtimeSystemTools(session);
  const parts = [
    // Forks already contain their source's instruction history. Do not prepend a
    // synthetic fresh baseline or suppress genuine deltas against that preview.
    ...(session.sessionManager.getHeader()?.parentSession
      ? branchParts
      : [
          ...projectRuntimeSystemPrompt(session.systemPrompt, "runtime", tools),
          ...withoutRuntimeSystemPrompt(branchParts, session.systemPrompt, tools),
        ]),
    ...input.streamingParts,
    ...input.queuedParts,
    ...input.transientParts,
  ];
  return {
    workspacePath: input.workspacePath,
    sessionId: input.sessionId,
    sessionFile: session.sessionFile ?? "",
    sessionListed: input.sessionListed,
    // Live tool progress replaces the branch's unfinished tool placeholder.
    parts: withoutReplacedParts(parts),
    model: session.model
      ? { provider: session.model.provider, id: session.model.id, name: session.model.name }
      : undefined,
    fastMode: input.fastMode,
    preset: input.preset,
    fastModeAvailable: supportsFastMode(session.model),
    models: input.models,
    thinkingLevel: session.thinkingLevel,
    availableThinkingLevels: session.getAvailableThinkingLevels(),
    piSettings: {
      ...projectPiSettings(settingsManager, {
        autoCompact: session.autoCompactionEnabled,
        steeringMode: session.steeringMode,
        followUpMode: session.followUpMode,
      }),
      reloadPending: input.reloadPending,
    } satisfies PiSettings,
    streaming: session.isStreaming || Boolean(input.externalStreaming),
    diagnostics: [...input.diagnostics],
    commands: input.auxiliary
      ? []
      : [
          ...builtinSlashCommands.filter(
            (command) => !input.slashCommands || input.slashCommands.includes(command.name),
          ),
          ...input.commands,
        ].flatMap((command) => {
          const parsed = Schema.decodeUnknownOption(slashCommandSchema)(command);
          return Option.isSome(parsed) ? [parsed.value] : [];
        }),
    usage: input.usage,
    compatibility: input.compatibility,
    extensionUi: {
      title: input.extensionUi.title,
      statuses: input.extensionUi.statuses.map((status) => ({ ...status })),
      companions: input.extensionUi.companions?.map((companion) => ({ ...companion })) ?? [],
    },
    tree: input.auxiliary ? [] : projectTree(session.sessionManager, input.reportOnly),
  };
}

/** Later parts replace earlier ones by ID; live tool rows keep the branch's interview link. */
function withoutReplacedParts(parts: readonly UiPart[]): UiPart[] {
  const byId = new Map<string, UiPart>();
  for (const part of parts) {
    const previous = byId.get(part.id);
    byId.set(
      part.id,
      previous?.kind === "tool" && part.kind === "tool" && previous.interview && !part.interview
        ? {
            ...part,
            interview: previous.interview,
            interviewResult: part.interviewResult ?? previous.interviewResult,
          }
        : part,
    );
  }
  return [...byId.values()];
}
