import { basename, resolve } from "node:path";
import { Effect, Option, Stream } from "effect";
import {
  familyMember,
  familyMemberIds,
} from "../../contracts/session-families/session-family-document";
import { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import { expandHomePath, pathSpellings } from "../../services/filesystem/local-path";
import { SavedImages } from "../../services/filesystem/SavedImages";
import {
  CakeSessionRuntimes,
  type SessionRuntimeTarget,
} from "../../services/integrations/CakeSessionRuntimes";
import { readSavedPage } from "../../services/integrations/history";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { MessageBoardStorage } from "../../services/storage/MessageBoardStorage";
import { ReviewStorage } from "../../services/storage/ReviewStorage";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { SubagentCoordinator } from "../../services/subagents/SubagentCoordinator";
import { linkedImagePaths } from "../../utils/linked-images";
import { boardIdFor } from "../artifacts/messageBoards";

/** Absolute paths of the images a text links to, each in every spelling its file can have. */
const absoluteLinks = (text: string, workingDirectory: string) =>
  linkedImagePaths(text).flatMap((path) =>
    pathSpellings(expandHomePath(path)).map((spelling) => resolve(workingDirectory, spelling)),
  );

const sessionLinks = Effect.fn("LinkedImages.sessionLinks")(function* (
  target: SessionRuntimeTarget,
) {
  const links: string[] = [];
  let cursor: string | undefined;
  do {
    const previous: string | undefined = cursor;
    const page = yield* readSavedPage(target, cursor);
    for (const part of page.parts)
      if (part.kind === "text" || part.kind === "context")
        links.push(...absoluteLinks(part.text, target.workingDirectory));
    cursor = page.cursor === previous ? undefined : page.cursor;
  } while (cursor !== undefined);
  return links;
});

/** Every session whose messages can link into the checkout: those that worked in it, their side
 * chats and subagents, and the other members of their families, which receive their reports. */
const conversations = Effect.fn("LinkedImages.conversations")(function* (
  workingDirectory: string,
  sessionDirectory: string,
) {
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const bound = Option.isSome(bindings) ? yield* bindings.value.list() : [];
  const targets = new Map<string, SessionRuntimeTarget>();
  const add = (target: SessionRuntimeTarget) => {
    if (!targets.has(target.sessionId)) targets.set(target.sessionId, target);
  };
  const deleted = new Set(bound.filter((row) => row.deleted).map((row) => row.sessionId));
  const byId = new Map(bound.map((row) => [row.sessionId, row]));

  for (const row of bound) if (row.workingDirectory === workingDirectory) add(row);
  const runtimes = yield* CakeSessionRuntimes;
  yield* runtimes
    .sessionIds({ workingDirectory, sessionDirectory })
    .pipe(
      Stream.runForEach((sessionId) =>
        Effect.sync(() => add({ sessionId, workingDirectory, sessionDirectory })),
      ),
    );

  const reviews = yield* ReviewStorage;
  // A copy, because the loop adds side chats to the targets.
  const parentSessionIds = [...targets.keys()];
  for (const parentSessionId of parentSessionIds)
    for (const record of yield* reviews.listDiscussionRecords(workingDirectory, parentSessionId))
      if (record.agentSessionId)
        add({
          sessionId: record.agentSessionId,
          workingDirectory,
          sessionDirectory: reviews.agentSessionDirectory(
            workingDirectory,
            parentSessionId,
            record.id,
          ),
          direct: true,
        });

  const subagents = (yield* SubagentCoordinator).storage;
  for (const { privateSessionId, privateSessionDirectory, ...worker } of [
    ...(yield* subagents.list()),
    ...(yield* subagents.history.list()).map((record) => ({
      ...record,
      privateSessionDirectory: record.sessionDirectory,
    })),
  ])
    if (
      privateSessionDirectory &&
      (worker.workingDirectory === workingDirectory || targets.has(worker.parentSessionId))
    )
      add({
        sessionId: privateSessionId,
        workingDirectory: worker.workingDirectory,
        sessionDirectory: privateSessionDirectory,
      });

  const families = (yield* (yield* SessionFamilyStorage).list()).filter((family) =>
    familyMemberIds(family).some(
      (id) => familyMember(family, id)?.workingDirectory === workingDirectory,
    ),
  );
  for (const family of families)
    for (const sessionId of familyMemberIds(family)) {
      const member = familyMember(family, sessionId);
      if (member) add({ sessionId, workingDirectory: member.workingDirectory, sessionDirectory });
    }

  return {
    families,
    targets: [...targets.values()]
      .filter(({ sessionId }) => !deleted.has(sessionId))
      .map((target) => {
        const row = byId.get(target.sessionId);
        return row
          ? {
              sessionId: row.sessionId,
              workingDirectory: row.workingDirectory,
              sessionDirectory: row.sessionDirectory,
            }
          : target;
      }),
  };
});

const links = Effect.fn("LinkedImages.links")(function* (
  record: WorktreeRecord,
  sessionDirectory: string,
) {
  const runtimes = yield* CakeSessionRuntimes;
  const { families, targets } = yield* conversations(record.worktreePath, sessionDirectory);
  const said = yield* Effect.forEach(
    targets,
    (target) =>
      sessionLinks(target).pipe(
        // A session that its integration no longer has shows no messages either.
        Effect.catch((error) =>
          runtimes.hasTranscript(target).pipe(
            Effect.orElseSucceed(() => true),
            Effect.flatMap((exists) => (exists ? Effect.fail(error) : Effect.succeed([]))),
          ),
        ),
      ),
    { concurrency: 4 },
  );

  const boards = yield* MessageBoardStorage;
  const posted: string[] = [];
  for (const family of families)
    for (const { authorSessionId, body } of yield* boards.entries(boardIdFor(family.familyId)))
      posted.push(
        ...absoluteLinks(
          body,
          familyMember(family, authorSessionId)?.workingDirectory ?? family.workingDirectory,
        ),
      );

  // Permanent chats are not tied to a checkout, so find what they said by its folder's name.
  const memory = yield* Effect.serviceOption(ChatMemoryStorage);
  const name = basename(record.checkoutPath ?? record.worktreePath);
  const remembered: string[] = [];
  if (Option.isSome(memory))
    for (const spelling of new Set([name, encodeURI(name), encodeURIComponent(name)]))
      for (const text of yield* memory.value.textsContaining(spelling))
        remembered.push(...absoluteLinks(text, record.projectPath));
  return [...said.flat(), ...posted, ...remembered];
});

/** Copies the images in a checkout that messages link to, so that they still load without it. */
export const saveLinkedImages = Effect.fn("LinkedImages.save")(
  function* (record: WorktreeRecord, sessionDirectory: string) {
    yield* (yield* SavedImages).saveFrom(
      record.checkoutPath ?? record.worktreePath,
      yield* links(record, sessionDirectory),
    );
  },
  Effect.mapError(
    (cause) =>
      new ManagedWorktreeError({
        operation: "ManagedWorktrees.saveLinkedImages",
        retentionKind: "retryable",
        message: `Cake kept the checkout because it could not save the images its messages link to: ${cause.message}`,
      }),
  ),
);
