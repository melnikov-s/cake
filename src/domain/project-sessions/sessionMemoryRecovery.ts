import { Effect, Stream } from "effect";
import { isPermanentChatId } from "../../contracts/cake-chats/cake-chat-identity";
import { subagentLink } from "../../contracts/subagents/subagent-reference";
import { integrationHistoryPages } from "../../services/integrations/session-memory-history";
import { piHistoryPages, type HistoryPage } from "../../services/pi/session-memory-history";
import {
  SessionCatalogChanges,
  type SessionCatalogChange,
  type SessionCatalogResync,
} from "../../services/session-catalogs/SessionCatalogChanges";
import { ApplicationState } from "../../services/storage/ApplicationState";
import {
  ChatMemoryStorage,
  type SessionCapture,
  type SessionHealth,
} from "../../services/storage/ChatMemoryStorage";
import { findSessionFileById, streamSessionFiles } from "../../services/storage/session-files";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import {
  SessionBindingStorage,
  type SessionBinding,
} from "../../services/storage/SessionBindingStorage";
import { handoffChain, indexHandoffs } from "../../services/storage/sessionHandoffChain";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { SubagentStorage } from "../../services/storage/SubagentStorage";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { ofSubagent } from "../projects/projectTodos";
import { todoTarget } from "../cake-chats/chatMemory";
import { locations } from "./projectSessionLocations";
import { sessionDialogue, sessionFiling, subagentDialogue } from "./sessionMemory";

interface Worker {
  readonly privateSessionId: string;
  readonly parentSessionId: string;
  readonly handleId: string;
  readonly task: string;
  readonly title?: string;
}

interface Source {
  readonly chatId: string;
  readonly sessionId: string;
  readonly binding?: SessionBinding;
  readonly handoffRoot?: string | undefined;
  readonly worker?: Worker;
  readonly path?: string;
  readonly prior?: SessionHealth;
}

const warn = (error: unknown) => Effect.logWarning("Could not reconcile saved dialogue", error);

const gap = Effect.fn("SessionMemory.gap")(function* (prior: SessionHealth) {
  if (prior.status === "gap") return;
  const storage = yield* ChatMemoryStorage;
  yield* storage.capture({ ...prior, messages: [], health: { ...prior, status: "gap" } });
});

const workerFiling = Effect.fn("SessionMemory.workerFiling")(function* (
  chatId: string,
  worker: Worker,
) {
  const { parentSessionId, handleId } = worker;
  const parent = yield* sessionFiling(parentSessionId, chatId);
  const todo = yield* ofSubagent(parentSessionId, handleId);
  const subject = todo && (yield* todoTarget(chatId, todo.id));
  return {
    parentSessionId,
    ...("sideChatId" in parent && parent.sideChatId ? { sideChatId: parent.sideChatId } : null),
    ...(subject ? { subject } : null),
  };
});

/** A single pull consumer owns reconciliation; no next page is requested before SQLite commits. */
const recover = Effect.fn("SessionMemory.recover")(function* ({
  chatId,
  sessionId,
  binding,
  handoffRoot,
  worker,
  path,
  prior,
}: Source) {
  const memory = yield* ChatMemoryStorage;
  const integration = binding?.integration ?? "pi";
  const nativeId = binding?.nativeRef ?? worker?.privateSessionId ?? sessionId;
  const pages = path
    ? piHistoryPages(path, nativeId, prior, binding?.fork?.through)
    : binding && binding.integration !== "pi"
      ? integrationHistoryPages(binding, prior)
      : Stream.empty;
  let filing:
    | Pick<SessionCapture, "parentSessionId" | "sideChatId" | "subject" | "todoIds">
    | undefined;
  let title = worker?.title ?? binding?.name ?? prior?.title ?? binding?.fallbackTitle;
  let current = prior;
  yield* pages.pipe(
    Stream.runForEach((page: HistoryPage) =>
      Effect.gen(function* () {
        filing ??= yield* worker
          ? workerFiling(chatId, worker)
          : sessionFiling(sessionId, chatId, handoffRoot);
        title = worker?.title ?? page.title ?? title ?? (worker ? "Subagent" : "Session");
        const dialogue = worker
          ? subagentDialogue(
              worker.parentSessionId,
              worker.handleId,
              title,
              page.entries,
              page.first ? { task: worker.task } : undefined,
            )
          : sessionDialogue(sessionId, title, page.entries);
        const source = { chatId, sessionId, integration, title };
        yield* memory.capture({ ...source, ...filing, ...dialogue, health: page.health });
        current = { ...source, ...page.health };
      }),
    ),
    Effect.catch((error) =>
      Effect.gen(function* () {
        yield* warn(error);
        if (current) yield* gap(current);
        else {
          filing ??= yield* worker
            ? workerFiling(chatId, worker)
            : sessionFiling(sessionId, chatId, handoffRoot);
          yield* memory.capture({
            chatId,
            sessionId,
            ...filing,
            title: title ?? "Session",
            integration,
            messages: [],
            health: { status: "unknown", fingerprint: "", checkpoint: "" },
          });
        }
      }),
    ),
  );
}, Effect.catch(warn));

const fileAt = (sessionId: string, workingDirectory: string, root: string) =>
  Effect.tryPromise(() => findSessionFileById(sessionId, { workingDirectory, root }));

const recoverWorkers = Effect.fn("SessionMemory.workers")(function* (
  root: string,
  parents: ReadonlyMap<string, string>,
  missing: Map<string, SessionHealth>,
) {
  const workers = yield* SubagentStorage;
  const memory = yield* ChatMemoryStorage;
  const saved = [
    ...(yield* workers.history.list()).filter((row) => !row.fromMemory && !row.builtWidget),
    ...(yield* workers.list())
      .filter((row) => !row.lookup && !row.widgetBuild)
      .map((row) => ({ ...row, sessionDirectory: row.privateSessionDirectory ?? root })),
  ];
  for (const row of saved) {
    const { parentSessionId, privateSessionId, handleId, sessionDirectory, workingDirectory } = row;
    const source = parents.has(parentSessionId) ? undefined : yield* memory.source(parentSessionId);
    if (source?.sideChatId) continue;
    const parent = source?.chatId ?? parentSessionId;
    const chatId = parents.get(parent);
    if (!chatId) continue;
    const sessionId = subagentLink(parentSessionId, handleId);
    const prior = missing.get(sessionId);
    const binding = yield* (yield* SessionBindingStorage).get(privateSessionId);
    if (binding?.deleted) continue;
    const path =
      !binding || binding.integration === "pi"
        ? yield* fileAt(privateSessionId, workingDirectory, sessionDirectory).pipe(
            Effect.catch(warn),
          )
        : undefined;
    if (!path && (!binding || binding.integration === "pi")) continue;
    yield* recover({
      chatId,
      sessionId,
      worker: { ...row, parentSessionId: parent },
      ...(binding ? { binding } : null),
      ...(prior ? { prior } : null),
      ...(path ? { path } : null),
    });
    missing.delete(sessionId);
  }
});

const scan = Effect.fn("SessionMemory.scan")(function* (root: string) {
  const memory = yield* ChatMemoryStorage;
  const bindings = yield* (yield* SessionBindingStorage).list();
  const known = new Map(bindings.map((row) => [row.sessionId, row]));
  const chains = indexHandoffs(bindings);
  const registered = yield* locations({ includeInactive: true });
  const archives = yield* SessionArchiveStorage;
  const families = (yield* (yield* SessionFamilyStorage).state()).families;
  const missing = new Map<string, SessionHealth>();
  const parents = new Map<string, string>();
  const excluded = new Set(yield* memory.sourceIds());
  for (const project of registered.filter((row) => row.projectPath === row.workingDirectory)) {
    const chatId = projectChatSessionId(project.projectPath);
    parents.set(chatId, chatId);
    for (const row of yield* memory.health({ chatId })) missing.set(row.sessionId, row);
    // Include retired checkouts which still own archived or nested sessions.
    const directories = new Set(
      registered
        .filter((row) => row.projectPath === project.projectPath)
        .map((row) => row.workingDirectory),
    );
    const retained = new Map<string, Set<string>>();
    const retain = (workingDirectory: string, sessionId: string) => {
      if (directories.has(workingDirectory)) return;
      const ids = retained.get(workingDirectory) ?? new Set<string>();
      ids.add(sessionId);
      retained.set(workingDirectory, ids);
    };
    for (const family of families)
      if (family.projectPath === project.projectPath) {
        retain(family.workingDirectory, family.parentSessionId);
        for (const child of family.children) retain(child.workingDirectory, child.sessionId);
      }
    yield* archives.resolvedProjects(project.projectPath).pipe(
      Stream.runForEach((row) => Effect.sync(() => retain(row.workingDirectory, row.sessionId))),
      Effect.catch(warn),
    );
    const visit = Effect.fn("SessionMemory.visit")(function* (
      sessionId: string,
      binding?: SessionBinding,
      path?: string,
    ) {
      if (
        parents.has(sessionId) ||
        excluded.has(sessionId) ||
        isPermanentChatId(sessionId) ||
        binding?.deleted
      )
        return;
      parents.set(sessionId, chatId);
      const prior = missing.get(sessionId);
      missing.delete(sessionId);
      yield* recover({
        chatId,
        sessionId,
        ...(binding ? { binding } : null),
        handoffRoot: binding?.handoffFrom ? chains.get(sessionId)?.sessionIds[0] : undefined,
        ...(path ? { path } : null),
        ...(prior ? { prior } : null),
      });
    });
    // An archived location authorizes its named sessions, not every file there.
    for (const workingDirectory of [...directories, ...retained.keys()]) {
      for (const root of new Set([project.sessionDirectory, project.resolvedSessionDirectory])) {
        yield* streamSessionFiles({ workingDirectory, root }).pipe(
          Stream.runForEach((file) => {
            if (!directories.has(workingDirectory) && !retained.get(workingDirectory)?.has(file.id))
              return Effect.void;
            const binding = known.get(file.id);
            if (
              binding &&
              (binding.integration !== "pi" ||
                binding.workingDirectory !== workingDirectory ||
                binding.sessionDirectory !== project.sessionDirectory)
            )
              return Effect.void;
            return visit(file.id, binding, file.path);
          }),
          Effect.catch(warn),
        );
      }
    }
    for (const binding of known.values())
      if (
        binding.integration !== "pi" &&
        binding.sessionDirectory === project.sessionDirectory &&
        (directories.has(binding.workingDirectory) ||
          retained.get(binding.workingDirectory)?.has(binding.sessionId))
      )
        yield* visit(binding.sessionId, binding);
  }
  yield* recoverWorkers(root, parents, missing);
  for (const prior of missing.values()) yield* gap(prior).pipe(Effect.catch(warn));
});

const changed = Effect.fn("SessionMemory.changed")(function* (
  projectPath: string,
  sessionId: string,
  workingDirectory?: string,
) {
  if (isPermanentChatId(sessionId)) return;
  const memory = yield* ChatMemoryStorage;
  if (yield* memory.source(sessionId)) return;
  const chatId = projectChatSessionId(projectPath);
  const [prior] = yield* memory.health({ chatId }, sessionId);
  if (!workingDirectory) {
    if (prior) yield* gap(prior);
    return;
  }
  const location = (yield* locations({ includeInactive: true })).find(
    (row) => row.projectPath === projectPath && row.workingDirectory === workingDirectory,
  );
  if (!location) return;
  const binding = yield* (yield* SessionBindingStorage).get(sessionId);
  if (
    binding &&
    (binding.deleted ||
      binding.workingDirectory !== workingDirectory ||
      binding.sessionDirectory !== location.sessionDirectory)
  )
    return;
  const path =
    !binding || binding.integration === "pi"
      ? yield* fileAt(sessionId, workingDirectory, location.sessionDirectory)
      : undefined;
  if (!path && (!binding || binding.integration === "pi")) {
    if (prior) yield* gap(prior);
    return;
  }
  yield* recover({
    chatId,
    sessionId,
    ...(path ? { path } : null),
    ...(binding ? { binding } : null),
    handoffRoot: binding?.handoffFrom ? (yield* handoffChain(sessionId)).sessionIds[0] : undefined,
    ...(prior ? { prior } : null),
  });
});

export function memoryRecoveryEvents(
  projects: Stream.Stream<readonly string[]>,
  events: Stream.Stream<SessionCatalogChange | SessionCatalogResync>,
) {
  const registration = projects.pipe(
    Stream.map((paths) => JSON.stringify([...paths].sort())),
    Stream.changes,
    Stream.map(() => ({ _tag: "Resync" as const })),
  );
  return Stream.merge(registration, events).pipe(
    Stream.filter(
      (event) =>
        event._tag === "Resync" ||
        event._tag === "ProjectSessionTurnSettled" ||
        event._tag === "ProjectSessionChanged" ||
        event._tag === "ProjectSessionRemoved" ||
        event._tag === "ProjectSessionsTransitioned",
    ),
  );
}

/** Subscribe before discovery. Startup and missed events reconcile all sources, normal
 * changes only the named source. No timer or repeated scan while Cake is idle. */
export const runMemoryRecovery = Effect.fn("SessionMemory.run")(function* (subagentRoot: string) {
  const events = yield* (yield* SessionCatalogChanges).subscribe();
  const projects = (yield* ApplicationState)
    .changes()
    .pipe(Stream.map(({ state }) => state.projects.map((project) => project.path)));
  yield* memoryRecoveryEvents(projects, events).pipe(
    Stream.runForEach((event) => {
      switch (event._tag) {
        case "Resync":
          return scan(subagentRoot).pipe(Effect.catch(warn));
        case "ProjectSessionTurnSettled":
        case "ProjectSessionChanged":
          return changed(event.projectPath, event.sessionId, event.workingDirectory).pipe(
            Effect.catch(warn),
          );
        case "ProjectSessionRemoved":
          return changed(event.projectPath, event.sessionId).pipe(Effect.catch(warn));
        case "ProjectSessionsTransitioned":
          return Effect.forEach(
            event.sessions,
            (row) =>
              changed(event.projectPath, row.sessionId, row.workingDirectory).pipe(
                Effect.catch(warn),
              ),
            { discard: true },
          );
        default:
          return Effect.void;
      }
    }),
  );
});
