import type { AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  forgetArtifactViews,
  readArtifactViews,
  toldNoArtifactViews,
  withArtifactViewChanges,
} from "../../../contracts/artifacts/artifact-view-changes";
import {
  originalInputOf,
  widgetMessageOf,
  type InternalInput,
} from "../../../contracts/conversations/internal-input";
import type { Attachment, UiPart } from "../../../contracts/conversations/session-contract";
import type { ProjectSessionPresentationMode } from "../../../contracts/project-sessions/project-session-presentation";
import {
  addResponseModeReminder,
  addPlaybackObservation,
  forgetResponseStyle,
  neededResponseStyle,
  responseModeFromReminder,
  stripResponseModeReminder,
  type ConversationResponseMode,
  type ResponseStyle,
  type ToldResponseStyle,
} from "../../../contracts/conversations/response-mode-reminders";
import {
  addPresentationModeReminder,
  presentationModeFromReminder,
  stripPresentationModeReminder,
} from "../../../contracts/conversations/presentation-mode-reminders";
import {
  internalInputOrigins,
  isAutomaticInput,
  isTopicHumanInput,
  admittedIncomingParts,
  queuedAutomaticInputPart,
} from "./internal-input-projection";
import { textFromContent } from "./tool-projection";
import { promptText } from "./user-message-transport";
import { projectQueuedMessages, queuedMessageIds } from "./queued-message-projection";

export type QueuedInputPayload = {
  itemId: string;
  turnId?: string;
  text: string;
  content: string;
  attachments: Attachment[];
  renderUserMessageAsMarkdown: boolean;
  command?: string;
};

/** Cake's own entry with the voice guidance that compaction dropped. The chat shows this title. */
const restoredResponseMode = "Cake · response mode";
type SessionHistory = Pick<SessionManager, "getBranch" | "buildContextEntries">;

/** What Pi's active branch last told the agent. Before that, its instructions say it. */
function toldResponseStyle(
  sessionManager: SessionHistory,
  instructed: ResponseStyle = "text",
): ToldResponseStyle {
  const carrier = sessionManager
    .getBranch()
    .flatMap((entry) => {
      const content =
        entry.type === "message" && entry.message.role === "user"
          ? entry.message.content
          : entry.type === "custom_message" && entry.customType === restoredResponseMode
            ? entry.content
            : undefined;
      const style = responseModeFromReminder(textFromContent(content));
      return style ? [{ id: entry.id, style }] : [];
    })
    .at(-1);
  if (!carrier) return instructed;
  return sessionManager.buildContextEntries().some(({ id }) => id === carrier.id)
    ? carrier.style
    : forgetResponseStyle(carrier.style);
}

/**
 * Puts the voice guidance back as soon as compaction dropped it. A run that goes on, and messages
 * that waited meanwhile, then have it too.
 */
export function restoreVoiceGuidance(
  sessionManager: SessionHistory & Pick<SessionManager, "appendCustomMessageEntry">,
  delegates = false,
) {
  if (toldResponseStyle(sessionManager) === "forgotten")
    sessionManager.appendCustomMessageEntry(
      restoredResponseMode,
      addResponseModeReminder("", "voice", delegates),
      true,
    );
}

export function turnInputContent(input: {
  readonly session: Pick<
    AgentSession,
    "sessionManager" | "isStreaming" | "getSteeringMessages" | "getFollowUpMessages"
  >;
  readonly heldInputs: readonly {
    readonly content: string;
    readonly delivery: "steer" | "follow-up";
  }[];
  readonly busy: boolean;
  readonly internalInput: (content: string) => InternalInput | undefined;
  readonly text: string;
  readonly attachments: Attachment[];
  readonly delivery: "prompt" | "steer" | "follow-up";
  readonly presentationMode?: ProjectSessionPresentationMode;
  readonly responseMode?: ConversationResponseMode;
  readonly internal?: InternalInput;
  /** Whether the agent has subagents. */
  readonly delegates?: boolean;
  /** How the session's instructions ask for replies. */
  readonly instructed?: ResponseStyle;
}) {
  const { session, text, attachments, delivery, presentationMode, internal } = input;
  // Reports and other sessions' messages name no mode, and keep the one that the user chose.
  const responseMode =
    input.responseMode ?? (isTopicHumanInput(text, internal) ? "text" : undefined);
  // Pi's active branch is the authority, so reload, editing, branching and Tool
  // Compact naturally recover (or reset) the modes without a second persisted flag.
  const previousModes = (delivery: "prompt" | "steer" | "follow-up") => {
    let presentation: ProjectSessionPresentationMode = "normal";
    let response: ToldResponseStyle = "text";
    let artifactViews = toldNoArtifactViews;
    const consume = (
      messages: readonly string[],
      origin?: (message: string) => InternalInput | undefined,
    ) => {
      for (const message of messages) {
        presentation = presentationModeFromReminder(message) ?? presentation;
        response = responseModeFromReminder(message) ?? response;
        artifactViews = readArtifactViews(
          artifactViews,
          stripPresentationModeReminder(stripResponseModeReminder(message)),
          origin?.(message),
        );
      }
    };
    const branch = session.sessionManager.getBranch();
    const origins = internalInputOrigins(branch);
    const inContext = new Set(session.sessionManager.buildContextEntries().map(({ id }) => id));
    for (const entry of branch) {
      if (entry.type !== "message" || entry.message.role !== "user") continue;
      const content =
        typeof entry.message.content === "string"
          ? entry.message.content
          : entry.message.content
              .filter((item) => item.type === "text")
              .map((item) => item.text)
              .join("\n");
      consume([content], () => origins.get(entry.id));
      if (!inContext.has(entry.id)) artifactViews = forgetArtifactViews(artifactViews);
    }
    response = toldResponseStyle(session.sessionManager, input.instructed);
    if (delivery !== "prompt") {
      consume(session.getSteeringMessages(), (content) => input.internalInput(content));
      consume(
        input.heldInputs.filter((item) => item.delivery === "steer").map((item) => item.content),
        (content) => input.internalInput(content),
      );
    }
    if (delivery === "follow-up") {
      consume(session.getFollowUpMessages(), (content) => input.internalInput(content));
      consume(
        input.heldInputs
          .filter((item) => item.delivery === "follow-up")
          .map((item) => item.content),
        (content) => input.internalInput(content),
      );
    }
    return { presentation, response, artifactViews };
  };

  if (text.startsWith("/")) return promptText(text, attachments);
  const previous = previousModes(
    delivery === "prompt" && (session.isStreaming || input.busy || input.heldInputs.length > 0)
      ? "follow-up"
      : delivery,
  );
  const content = promptText(
    withArtifactViewChanges(text, previous.artifactViews, internal).text,
    attachments,
  );
  const presented =
    presentationMode === undefined
      ? content
      : addPresentationModeReminder(content, previous.presentation, presentationMode);
  const needed = neededResponseStyle(
    previous.response,
    typeof responseMode === "object" ? responseMode.mode : responseMode,
  );
  return addPlaybackObservation(
    needed ? addResponseModeReminder(presented, needed, input.delegates) : presented,
    responseMode,
  );
}

export function projectPendingInputParts(
  queues: {
    readonly steering: readonly QueuedInputPayload[];
    readonly "follow-up": readonly QueuedInputPayload[];
  },
  internalInputById: (turnId: string) => InternalInput | undefined,
): UiPart[] {
  const parts = projectQueuedMessages(
    queues.steering.map((item) => item.content),
    queues["follow-up"].map((item) => item.content),
  );
  const payloads = new Map<string, QueuedInputPayload>();
  for (const [lane, items] of [
    ["steering", queues.steering],
    ["queued", queues["follow-up"]],
  ] as const) {
    const ids = queuedMessageIds(
      lane === "steering" ? "queued-steering" : "queued-follow-up",
      lane,
      items.map((item) => item.content),
    );
    items.forEach((item, index) => {
      const id = ids[index];
      if (id) payloads.set(id, item);
    });
  }
  return parts.flatMap((part) => {
    const item = payloads.get(part.id);
    const internal = item?.turnId ? internalInputById(item.turnId) : undefined;
    const original = originalInputOf(internal);
    const widgetMessage = widgetMessageOf(internal);
    const notices = admittedIncomingParts(internal, item?.text ?? "");
    const row: UiPart =
      part.kind === "text" && item
        ? {
            ...part,
            text:
              part.crossSession || part.scheduled
                ? part.text
                : internal?._tag === "UserWithReminders"
                  ? (internal.userText ?? internal.text)
                  : item.text,
            renderAs: item.renderUserMessageAsMarkdown ? ("markdown" as const) : part.renderAs,
            queuedInput: {
              itemId: item.itemId,
              ...(item.turnId ? { turnId: item.turnId } : null),
              ...(item.command ? { command: item.command } : null),
              text:
                internal?._tag === "UserWithReminders"
                  ? (internal.userText ?? internal.text)
                  : item.text,
              attachments: item.attachments,
              renderUserMessageAsMarkdown: item.renderUserMessageAsMarkdown,
              ...(original ? { original } : null),
              ...(widgetMessage ? { widgetMessage } : null),
            },
          }
        : part;
    return [
      ...notices,
      isAutomaticInput(internal) && row.kind === "text"
        ? queuedAutomaticInputPart(internal, row)
        : row,
    ];
  });
}
