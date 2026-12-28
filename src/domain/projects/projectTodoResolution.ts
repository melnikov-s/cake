import { Effect } from "effect";
import { isCakeChatSideChatId } from "../../contracts/cake-chats/cake-chat-identity";
import * as discussionSessionReferences from "../discussion-sessions/discussionSessionReferences";
import { resolveSessionReference } from "../../contracts/project-sessions/session-reference";
import {
  CAKE_CHAT_TODO_SCOPE,
  PROJECT_TODO_OPEN_LIMIT,
  isCakeChatTodoScope,
  projectTodoCompletionHeld,
  projectTodoSessionIds,
  type ProjectTodo,
} from "../../contracts/projects/project-todos";
import { ProjectError } from "../../contracts/projects/project-error";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { sessionDirectoryPath } from "../../services/storage/session-files";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { familyMemberIds } from "../../contracts/session-families/session-family-document";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import { logSlowPhases } from "../../utils/slow-phases";
import * as locations from "../project-sessions/projectSessionLocations";
import * as todos from "./projectTodos";

/** Source/message/report links are context, not required work; only session associations count.
 *
 * Metadata only: one resolution-index snapshot and filename-only identity enumeration.
 * Native Side Chats join their saved Discussion status, never Project Session resolution.
 * Include all projects in suffix ambiguity checks, plus retained resolved identities whose
 * checkout has been retired. Never acquire a runtime or inspect a transcript/catalog.
 * Children inherit their root's resolution, not their own transcript namespace.
 * A Project list counts only its own Project's families; global Cake Chat's list spans projects.
 * Items of several lists can share one snapshot, so each names its own list.
 */
const joinReferences = Effect.fn("ProjectTodos.joinResolution")(
  function* <A>(
    items: readonly A[],
    scopeOf: (item: A) => string,
    workReferences: (item: A) => readonly string[],
  ) {
    if (!items.some((item) => workReferences(item).length))
      return items.map((item) => ({ item, sessions: [] }));
    return yield* logSlowPhases("projectTodos.joinReferences", "families", (timer) =>
      Effect.gen(function* () {
        const families = (yield* (yield* SessionFamilyStorage).state()).families;
        const configuration = yield* ProjectSessionConfiguration;
        timer.enter("resolution");
        const index = yield* (yield* SessionArchiveStorage).resolutionSnapshot();
        const resolvedIds = new Set(Object.values(index.directories).flat());
        timer.enter("locations");
        const allLocations = yield* locations.locations({ includeInactive: true });
        timer.enter("sessionIds");
        const present = yield* (yield* CakeSessionRuntimes).sessionIdsAt(allLocations);
        timer.enter("sideChats");
        const sideChats = new Map(
          yield* Effect.forEach(
            [...new Set(items.flatMap(workReferences))].filter((id) => isCakeChatSideChatId(id)),
            (sessionId) =>
              discussionSessionReferences.lookup(sessionId).pipe(
                Effect.map(({ reference }) => [sessionId, reference] as const),
                Effect.catchTag("DiscussionSessionError", () =>
                  Effect.succeed([sessionId, undefined] as const),
                ),
              ),
          ),
        );
        const roster = [
          ...new Set([...resolvedIds, ...present.flat(), ...families.flatMap(familyMemberIds)]),
        ];
        timer.enter("match");
        timer.count({
          items: items.length,
          locations: allLocations.length,
          identities: roster.length,
        });
        return items.map((item) => ({
          item,
          sessions: workReferences(item)
            .map((reference) => {
              const scope = scopeOf(item);
              if (sideChats.has(reference)) {
                const discussion = sideChats.get(reference);
                return discussion &&
                  (isCakeChatTodoScope(scope) || discussion.projectPath === scope)
                  ? { sessionId: reference, resolved: discussion.resolved }
                  : {
                      sessionId: reference,
                      resolved: null,
                      reason: "Unknown or out-of-project Side Chat",
                    };
              }
              const identity = resolveSessionReference(reference, roster);
              if (!identity.ok || !roster.includes(identity.sessionId))
                return {
                  sessionId: reference,
                  resolved: null,
                  reason: "Unknown or ambiguous session",
                };
              const sessionId = identity.sessionId;
              const family = families.find((family) => familyMemberIds(family).includes(sessionId));
              const resolved = family
                ? (isCakeChatTodoScope(scope) || family.projectPath === scope) &&
                  (
                    index.directories[
                      sessionDirectoryPath({
                        workingDirectory: family.workingDirectory,
                        root: configuration.sessionDirectory,
                      })
                    ] ?? []
                  ).includes(family.parentSessionId)
                : resolvedIds.has(sessionId);
              return { sessionId, resolved };
            })
            .filter(
              (session, index, sessions) =>
                sessions.findIndex((other) => other.sessionId === session.sessionId) === index,
            ),
        }));
      }),
    );
  },
  Effect.mapError(
    (cause) => new ProjectError({ operation: "todoResolution", message: cause.message }),
  ),
);

export const join = (scope: string, items: readonly ProjectTodo[]) =>
  joinReferences(items, () => scope, projectTodoSessionIds);

/** `join` for items of several lists. */
export const joinLists = <A extends { readonly scope: string; readonly item: ProjectTodo }>(
  items: readonly A[],
) =>
  joinReferences(
    items,
    ({ scope }) => scope,
    ({ item }) => projectTodoSessionIds(item),
  );

type Joined = {
  readonly item: ProjectTodo;
  readonly sessions: readonly { readonly resolved: boolean | null }[];
};
const closes = ({ item, sessions }: Joined) =>
  item.state === "open" &&
  !projectTodoCompletionHeld(item) &&
  sessions.length > 0 &&
  sessions.every((session) => session.resolved === true);
const reopens = ({ item, sessions }: Joined) =>
  item.state === "done" &&
  (item.completion?.by === "sessions" || item.completion?.by === "agent") &&
  sessions.some((session) => session.resolved === false);
/** Whether `completeLinked` would change this item, apart from a restore that still waits. */
export const isStale = (joined: Joined) => closes(joined) || reopens(joined);

/** A v11 restore may have committed without either a notification or a recovery ID.
 * Check the old list's compact references once at startup. Only hydrate confirmed
 * reopen candidates; unknown references stay queued for bounded background retries. */
export const checkUpgradeRestores = Effect.fn("ProjectTodos.checkUpgradeRestores")(function* (
  scope: string,
  start: number,
  limit: number,
) {
  const { todoLifecycle } = yield* ApplicationState;
  const read = Effect.gen(function* () {
    const value = yield* todos.list(scope);
    const checks = value.upgradeChecks?.slice(start, start + limit) ?? [];
    const slots = Math.min(50, PROJECT_TODO_OPEN_LIMIT - value.items.length);
    const joined = yield* joinReferences(
      checks,
      () => scope,
      (item) => item.sessionIds,
    );
    return { joined, slots };
  });
  yield* todoLifecycle.reconcile(read, ({ joined, slots }) => {
    const checked: string[] = [];
    const reopen: { id: string; revision: number }[] = [];
    for (const { item, sessions } of joined) {
      if (sessions.some((session) => session.resolved === false)) {
        if (reopen.length >= slots) continue;
        reopen.push(item);
      } else if (sessions.some((session) => session.resolved === null)) continue;
      checked.push(item.id);
    }
    return todos.reopenRestored(scope, reopen, [], checked);
  });
});

/** Repair persisted state as well as lifecycle events. Required sessions own automatic
 * completion unless an attention request, remainingWork or an explicit reopen holds the item.
 * Restore reopens session-linked agent completion too. Revision checks preserve concurrent
 * edits and explicit Human Done.
 */
export const completeLinked = Effect.fn("ProjectTodos.completeLinked")(function* (
  scope: string,
  itemIds?: ReadonlySet<string>,
) {
  const { todoLifecycle } = yield* ApplicationState;
  const read = Effect.gen(function* () {
    const value = yield* todos.list(scope);
    // Only a recorded lifecycle transition can request recovery. Normal open-list
    // discovery never needs to find which historical sessions might have changed.
    const pending = itemIds
      ? (value.pendingReopens?.filter((id) => itemIds.has(id)) ?? [])
      : (value.pendingReopens?.slice(
          0,
          Math.max(0, PROJECT_TODO_OPEN_LIMIT - value.items.length),
        ) ?? []);
    const items = itemIds
      ? yield* todos.lookup(scope, [...itemIds])
      : pending.length
        ? [
            ...value.items,
            ...(yield* todos.lookup(scope, pending)).filter((item) => item.state === "done"),
          ]
        : value.items;
    const candidates = items.filter(
      (item) =>
        item.state === "open" ||
        item.completion?.by === "sessions" ||
        item.completion?.by === "agent",
    );
    const joined = yield* join(scope, candidates);
    // An unavailable roster or Side Chat index is not evidence of resolution.
    // Do not acknowledge the restore until it can be decided authoritatively.
    const unknown = new Set(
      joined
        .filter(({ sessions }) => sessions.some((session) => session.resolved === null))
        .map(({ item }) => item.id),
    );
    return { joined, checked: pending.filter((id) => !unknown.has(id)) };
  });
  yield* todoLifecycle.reconcile(read, ({ joined, checked }) =>
    Effect.gen(function* () {
      yield* todos.completeResolved(
        scope,
        joined.filter(closes).map(({ item }) => item),
      );
      yield* todos.reopenRestored(
        scope,
        joined.filter(reopens).map(({ item }) => item),
        checked,
      );
    }),
  );
});

/** Both UI and tools use this after an actual committed lifecycle transition. Context only;
 * never sends messages, wakes agents, resolves sessions, or acknowledges report receipts.
 * The session's Project list hears every change; global Cake Chat's list only hears about
 * sessions it links, since it spans every project.
 */
export const recordLifecycle = Effect.fn("ProjectTodos.recordLifecycle")(function* (
  projectPath: string,
  sessionId: string,
  resolved: boolean,
) {
  const family = yield* (yield* SessionFamilyStorage).familyForMember(sessionId);
  const members = family ? familyMemberIds(family) : [sessionId];
  yield* (yield* ApplicationState).todoLifecycle.transition(
    Effect.gen(function* () {
      for (const scope of [projectPath, CAKE_CHAT_TODO_SCOPE]) {
        const value = yield* todos.list(scope);
        for (const memberId of members) {
          const history = yield* todos.linkedArchive(scope, memberId);
          const link = [...value.items, ...history]
            .flatMap((item) => item.associations)
            .find((link) => link.kind === "session" && link.sessionId === memberId);
          if (!link && !history.length && isCakeChatTodoScope(scope)) continue;
          const restoreIds = resolved
            ? []
            : history
                .filter(
                  (item) => item.completion?.by === "sessions" || item.completion?.by === "agent",
                )
                .map((item) => item.id);
          yield* todos.recordSessionChange(
            scope,
            memberId,
            link?.title ?? "Project Session",
            resolved,
            restoreIds,
          );
        }
      }
    }),
  );
});

/** After a committed resolution: the session's Project list and global Cake Chat's list. */
export const completeLinkedForProject = Effect.fn("ProjectTodos.completeLinkedForProject")(
  function* (projectPath: string) {
    yield* completeLinked(projectPath);
    yield* completeLinked(CAKE_CHAT_TODO_SCOPE);
  },
);
