import { Effect } from "effect";
import { ArtifactRuntimeError } from "../../contracts/artifacts/artifact-runtime";
import type { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSideChatId,
} from "../../contracts/cake-chats/cake-chat-identity";
import type { WidgetRepairInput, WidgetRepairReceipt } from "../../contracts/widgets/widget-errors";
import type { CakeSessionHandle } from "../../services/integrations/CakeSessionRuntimes";
import { ClientEvents } from "../../services/clients/ClientEvents";
import { ArtifactStorage } from "../../services/storage/ArtifactStorage";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { WidgetErrors } from "../../services/widgets/WidgetErrors";
import * as artifactWorkflows from "../artifacts/artifactWorkflows";
import { openRecipient } from "../conversations/messageDelivery";
import { projectSideChatParent } from "../discussion-sessions/discussionSessions";
import { sessionTitle } from "../triggers/agentConditions";

const failed = (message: string) => new ArtifactRuntimeError({ operation: "repair", message });

const isSideChat = Effect.fn("WidgetRepairs.isSideChat")(function* (sessionId: string) {
  return isCakeChatSideChatId(sessionId) || Boolean(yield* projectSideChatParent(sessionId));
});

const mayUse = (sessionId: string, lineageId: ArtifactLineageId) =>
  artifactWorkflows
    .resolveEffectiveReference(sessionId, `cake://artifact/${lineageId}`)
    .pipe(Effect.isSuccess);

/** Sending would restore a resolved session. Only the chat that shows the widget may do that. */
const isResolved = Effect.fn("WidgetRepairs.isResolved")(function* (sessionId: string) {
  return Boolean(yield* (yield* SessionArchiveStorage).resolvedProjectEntry(sessionId));
});

const takesMessages: ReadonlySet<CakeSessionHandle["profile"]> = new Set([
  "ProjectSession",
  "CakeChatSession",
  "DiscussionSession",
]);
/** Review chats and agents without Cake's tools can talk about a widget and not change it. */
const canRepair = Effect.fn("WidgetRepairs.canRepair")(function* (sessionId: string) {
  const handle = yield* openRecipient(sessionId);
  if (handle.reviewChat || !takesMessages.has(handle.profile)) return false;
  const { integration = "pi", integrationCapabilities } = yield* handle.snapshot();
  return integration === "pi" || integrationCapabilities?.tools === true;
}, Effect.scoped);

/** The chats with a link to the widget, starting with those that made it, newest first. */
const linkedChats = Effect.fn("WidgetRepairs.linkedChats")(function* (
  lineageId: ArtifactLineageId,
) {
  const catalog = yield* (yield* ArtifactStorage).catalog();
  const lineage = catalog.lineages.find(({ id }) => id === lineageId);
  const { families } = yield* (yield* SessionFamilyStorage).state();
  const linked = catalog.links.flatMap(({ lineageId: id, target }) => {
    if (id !== lineageId) return [];
    if (target.type === "session") return [target.sessionId];
    const family = families.find(({ familyId }) => familyId === target.familyId);
    return family
      ? [family.parentSessionId, ...family.children.map(({ sessionId }) => sessionId)]
      : [];
  });
  const makers = (lineage?.revisions ?? [])
    .toSorted((a, b) => b.revision - a.revision)
    .map(({ publishedBySessionId }) => publishedBySessionId)
    .filter((sessionId) => linked.includes(sessionId));
  return [...new Set([...makers, ...linked])];
});

/**
 * The chat for a repair: the one that shows the widget, otherwise another open one that has it,
 * otherwise Global Cake Chat. What happens in a side chat stays there.
 */
const chooseChat = Effect.fn("WidgetRepairs.chooseChat")(function* ({
  lineageId,
  sessionId: shownIn,
}: WidgetRepairInput) {
  const shownInSideChat = shownIn !== undefined && (yield* isSideChat(shownIn));
  const linked = yield* linkedChats(lineageId);
  const sideChats = new Set(yield* Effect.filter(linked, isSideChat));
  const candidates = new Set([
    ...(shownIn === undefined ? [] : [shownIn]),
    ...(shownInSideChat
      ? []
      : [...linked.filter((sessionId) => !sideChats.has(sessionId)), ...sideChats]),
  ]);
  for (const candidate of candidates) {
    const suitable = yield* Effect.gen(function* () {
      if (!(yield* mayUse(candidate, lineageId))) return false;
      if (candidate !== shownIn && (yield* isResolved(candidate))) return false;
      return yield* canRepair(candidate);
    }).pipe(
      Effect.catch((error) =>
        Effect.logInfo("A chat cannot take a widget repair", { sessionId: candidate, error }).pipe(
          Effect.as(false),
        ),
      ),
    );
    if (suitable) return candidate;
  }
  if (shownInSideChat)
    return yield* failed(
      "The agent of this side chat can't change this widget, and Cake sends nothing from a side chat to another chat. Open the widget in a chat that has it, and repair it there.",
    );
  if (linked.length > 0 && sideChats.size === linked.length)
    return yield* failed(
      "This widget belongs to a side chat that Cake can't open, and Cake sends nothing from a side chat to another chat.",
    );
  return CAKE_CHAT_SESSION_ID;
});

/** Finds the chat and leaves the error there, so that the request that follows takes it along. */
export const prepare = Effect.fn("WidgetRepairs.prepare")(function* (input: WidgetRepairInput) {
  const { lineageId, revision, text } = input;
  const { snapshot } = yield* artifactWorkflows.readExactRevision(lineageId, revision);
  if (snapshot.kind !== "widget") return yield* failed("Only a widget can be repaired.");
  const sessionId = yield* chooseChat(input);
  if (!(yield* mayUse(sessionId, lineageId))) {
    // The user's click lets Global Cake Chat work on it.
    yield* artifactWorkflows.linkForSession(lineageId, sessionId);
    (yield* ClientEvents).broadcast({ type: "artifact-catalog-invalidated", lineageId });
  }
  yield* (yield* WidgetErrors).request({ sessionId, lineageId, revision, kind: "stopped", text });
  const name = (snapshot.title ?? lineageId).replace(/\s+/g, " ").trim().slice(0, 200);
  return {
    receipt: {
      sessionId,
      title: (yield* isSideChat(sessionId)) ? "Side chat" : yield* sessionTitle(sessionId),
    } satisfies WidgetRepairReceipt,
    message: `Repair the widget “${name}” (cake://artifact/${lineageId}@r${revision}).`,
  };
});
