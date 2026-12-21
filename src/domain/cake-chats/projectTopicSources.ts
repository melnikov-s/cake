import { Effect, Option } from "effect";
import {
  isCakeChatSessionId,
  cakeChatSideChatParentId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { SubagentStorage } from "../../services/storage/SubagentStorage";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { TaskInputStorage } from "../../services/storage/TaskInputStorage";
import { readTopicDialogue } from "../../services/pi/PiMessageHistory";
import type { TopicSource } from "../../services/pi-durable/project-topic-index";
import { findLocation } from "../project-sessions/projectSessionMetadata";

const sourceLocation = Effect.fn("ProjectTopics.sourceLocation")(function* (
  projectPath: string,
  sessionId: string,
) {
  if (isCakeChatSessionId(sessionId) || cakeChatSideChatParentId(sessionId)) return;
  const location = yield* findLocation({ sessionId }).pipe(Effect.option);
  if (Option.isNone(location) || location.value.projectPath !== projectPath) return;
  // Only the native Pi dialogue projector currently has the required visibility semantics.
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  if (Option.isSome(bindings)) {
    const binding = yield* bindings.value.get(sessionId);
    if (
      binding &&
      (binding.deleted || binding.integration !== "pi" || binding.nativeRef !== sessionId)
    )
      return;
  }
  return { ...location.value, sessionId };
});

/** Topic membership grants nothing. Resolve against the registered owner and the same
 * private-input/worker identities the application owns, before admitting any external ID. */
export const accessibleTopicSessions = Effect.fn("ProjectTopics.accessibleSessions")(function* (
  projectPath: string,
  sessionIds: readonly string[],
) {
  const application = yield* ApplicationState;
  if (
    !application.snapshot().projects.some((project) => project.path === projectPath) ||
    !(yield* (yield* ProjectAccess).isAllowed(projectPath))
  )
    return [];
  const workers = yield* SubagentStorage;
  const denied = new Set(yield* (yield* TaskInputStorage).recipients());
  for (const worker of yield* workers.list()) denied.add(worker.privateSessionId);
  for (const worker of yield* workers.history.list()) denied.add(worker.privateSessionId);
  const families = yield* SessionFamilyStorage;
  for (const parent of (yield* families.state()).sessionParents ?? [])
    if (parent.kind === "side-chat") denied.add(parent.sessionId);
  const visible = yield* Effect.forEach(
    sessionIds.filter((id) => !denied.has(id)),
    (id) => sourceLocation(projectPath, id),
    { concurrency: 8 },
  );
  return visible.flatMap((location) => (location ? [location.sessionId] : []));
});

/** Called after accessibility was checked for this operation. Re-resolve the exact
 * source route and check recipient protection again before opening Pi originals. */
export const readProjectTopicSource = Effect.fn("ProjectTopics.readSource")(function* (
  projectPath: string,
  source: TopicSource,
  offset: number,
  maxChars: number,
) {
  if (
    !(yield* (yield* ProjectAccess).isAllowed(projectPath)) ||
    (yield* (yield* TaskInputStorage).isRecipient(source.sessionId))
  )
    return;
  const location = yield* sourceLocation(projectPath, source.sessionId);
  if (!location) return;
  return yield* readTopicDialogue(location, source.entryId, offset, maxChars).pipe(
    Effect.catch(() => Effect.succeed(undefined)),
  );
});
