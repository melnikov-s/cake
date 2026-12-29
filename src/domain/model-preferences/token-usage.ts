import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Effect, Schema } from "effect";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatParentId,
  isCakeChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import {
  type MissingTokenUsage,
  type TokenUsageCell,
  TokenUsageError,
  type TokenUsageKind,
  type TokenUsageReport,
  TokenUsageRow,
} from "../../contracts/models/token-usage";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { IntegrationPlugins } from "../../services/integrations/plugins/IntegrationPlugins";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { AutomationStorage } from "../../services/storage/AutomationStorage";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { SubagentStorage } from "../../services/storage/SubagentStorage";
import { WorktreeStorage } from "../../services/storage/WorktreeStorage";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";

const readTimeout = "4 minutes";
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(TokenUsageRow));

interface Answer {
  readonly rows: readonly TokenUsageRow[];
  readonly missing: readonly MissingTokenUsage[];
  readonly withoutMessages?: string;
}
interface Period {
  readonly since: number;
  readonly until: number;
}
const nothing: Answer = { rows: [], missing: [] };
type Project = TokenUsageReport["projects"][number];
const noProject: Project = { id: "none", name: "No project" };

/** Finds the project of a folder: the project itself, a folder in it, or one of its checkouts. */
const projectDirectory = Effect.fn("TokenUsage.projectDirectory")(function* () {
  const projects = new Map(
    (yield* ApplicationState).snapshot().projects.map(({ path, name }) => [path, name]),
  );
  const checkouts = new Map(
    (yield* (yield* WorktreeStorage).load()).map(({ worktreePath, projectPath }) => [
      worktreePath,
      projectPath,
    ]),
  );
  const named = (path: string): Project => ({
    id: path,
    name: projects.get(path) ?? basename(path),
  });
  const at = (directory: string): Project => {
    for (let folder = directory; folder !== dirname(folder); folder = dirname(folder)) {
      const project = checkouts.get(folder) ?? (projects.has(folder) ? folder : undefined);
      if (project) return named(project);
      // Cake keeps checkouts of `~/dev/shop` in `~/dev/.shop-worktrees`, and forgets removed ones.
      const [, name] = /^\.(.+)-worktrees$/.exec(basename(dirname(folder))) ?? [];
      if (name && projects.has(join(dirname(dirname(folder)), name)))
        return named(join(dirname(dirname(folder)), name));
    }
    return directory === homedir() ? noProject : named(directory);
  };
  const chats = new Map(Array.from(projects.keys(), (path) => [projectChatSessionId(path), path]));
  const ofChat = (chatId: string): Project => {
    if (chatId === CAKE_CHAT_SESSION_ID) return noProject;
    const path = chats.get(chatId);
    return path ? named(path) : { id: chatId, name: "Removed project" };
  };
  return { at, ofChat, directories: [...projects.keys(), ...checkouts.keys()] };
});
type ProjectDirectory = Effect.Success<ReturnType<typeof projectDirectory>>;

/** What Cake recorded about each session when it was created. */
const classifier = Effect.fn("TokenUsage.classifier")(function* (projects: ProjectDirectory) {
  const memory = yield* ChatMemoryStorage;
  const families = yield* (yield* SessionFamilyStorage).state();
  const { runs } = yield* (yield* AutomationStorage).load();
  const subagents = yield* SubagentStorage;
  const workers = new Map(
    [...(yield* subagents.history.list()), ...(yield* subagents.list())].map((worker) => [
      worker.privateSessionId,
      worker,
    ]),
  );
  const automations = new Set(runs.map(({ sessionId }) => sessionId));
  const relationships = new Map(families.sessionPurposes?.map((item) => [item.sessionId, item]));
  const spawned = new Map(families.spawnedSessions.map((item) => [item.sessionId, item]));
  const sideChats = new Set<string>();
  // Started by another session, from before Cake recorded a purpose.
  const started = new Set(spawned.keys());
  for (const { sessionId, kind } of families.sessionParents ?? [])
    (kind === "side-chat" ? sideChats : started).add(sessionId);
  for (const { children } of families.families)
    for (const { sessionId } of children) started.add(sessionId);

  return Effect.fnUntraced(function* (sessionId: string) {
    const source = yield* memory.source(sessionId);
    return (row: TokenUsageRow) => {
      const worker = workers.get(sessionId);
      const relationship = relationships.get(sessionId);

      const kind = (): TokenUsageKind => {
        if (row.kind === "subagent") return "subagent";
        if (source?.sideChatId) return "side-chat";
        if (source) return source.chatId === CAKE_CHAT_SESSION_ID ? "cake-chat" : "project-chat";
        if (worker) return "subagent";
        if (sideChats.has(sessionId)) return "side-chat";
        if (row.kind) return row.kind;
        if (automations.has(sessionId)) return "automation";
        if (relationship)
          return relationship.createdPurpose === "user" ? "my-session" : "delegated";
        return started.has(sessionId) ? "delegated" : "my-session";
      };
      const project = (): Project => {
        if (source) return projects.ofChat(source.chatId);
        if (worker) {
          // A chat's worker runs in the home directory unless it was given a project.
          const parent = cakeChatSideChatParentId(worker.parentSessionId) ?? worker.parentSessionId;
          if (worker.projectPath) return projects.at(worker.projectPath);
          return isCakeChatSessionId(parent)
            ? projects.ofChat(parent)
            : projects.at(worker.parentWorkingDirectory);
        }
        const directory =
          relationship?.projectPath ?? spawned.get(sessionId)?.projectPath ?? row.workingDirectory;
        return directory ? projects.at(directory) : noProject;
      };
      return { kind: kind(), project: project() };
    };
  });
});

/** Asks every integration, and says which ones have sessions that are not in the answer. */
const readRows = Effect.fn("TokenUsage.readRows")(function* (
  { since, until }: Period,
  workingDirectories: readonly string[],
) {
  const registry = yield* IntegrationRegistry;
  const bindings = yield* (yield* SessionBindingStorage).list();
  const known = yield* (yield* IntegrationPlugins).list();
  const ids = new Set([
    ...(yield* registry.list()).map(({ id }) => id),
    ...bindings.map(({ integration }) => integration),
  ]);
  return yield* Effect.forEach(
    ids,
    Effect.fnUntraced(function* (id) {
      const own = bindings.filter(({ integration }) => integration === id);
      const { integration } = yield* registry.get(id).pipe(
        Effect.match({
          onSuccess: (integration) => ({ integration }),
          onFailure: () => ({ integration: undefined }),
        }),
      );
      const missing = (reason: string): Answer => ({
        rows: [],
        missing: [
          {
            name: integration?.name ?? known.find((entry) => entry.id === id)?.name ?? id,
            reason,
          },
        ],
      });
      if (!integration?.tokenUsage) {
        const active = own.some(({ createdAt, modifiedAt }) => (modifiedAt ?? createdAt) >= since);
        if (!active) return nothing;
        return missing(integration ? "It doesn’t report token usage." : "It isn’t turned on.");
      }
      const read = integration.tokenUsage.bind(integration);
      const sessions = own.map(({ sessionId, nativeRef }) => ({
        sessionId,
        nativeRef,
        integrationId: id,
      }));
      return yield* Effect.tryPromise({
        try: (signal) => read({ since, until, sessions, workingDirectories, signal }),
        catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
      }).pipe(
        Effect.flatMap((answer) =>
          decodeRows(answer).pipe(Effect.mapError(() => "Its answer has an unknown format.")),
        ),
        Effect.timeoutOrElse({
          duration: readTimeout,
          orElse: () => Effect.fail("Reading its sessions took too long."),
        }),
        Effect.match({
          onSuccess: (rows): Answer => ({
            rows,
            missing: [],
            ...(rows.length > 0 && rows.every(({ messages }) => !messages)
              ? { withoutMessages: integration.name }
              : null),
          }),
          onFailure: missing,
        }),
      );
    }),
    { concurrency: "unbounded" },
  );
});

/** Where the tokens of a period went. Reads transcripts, which takes seconds. */
export const readTokenUsage = Effect.fn("TokenUsage.read")(
  function* (period: Period) {
    const directory = yield* projectDirectory();
    const classify = yield* classifier(directory);
    const answers = yield* readRows(period, directory.directories);
    const projects = new Map<string, Project>();
    const sessions = Map.groupBy(
      answers.flatMap(({ rows }) => rows),
      (row) => row.sessionId,
    );
    const cells: TokenUsageCell[] = [];
    for (const [id, rows] of sessions) {
      const classifyRow = yield* classify(id);
      for (const row of rows) {
        const { kind, project } = classifyRow(row);
        projects.set(project.id, project);
        const { sessionId, model, tokens, costUsd, messages } = row;
        cells.push({
          sessionId,
          ...(row.at !== undefined && row.at >= period.since && row.at < period.until
            ? { at: row.at }
            : null),
          project: project.id,
          kind,
          model,
          tokens,
          ...(costUsd === undefined ? null : { costUsd }),
          ...(messages?.length ? { messages } : null),
        });
      }
    }
    return {
      ...period,
      projects: [...projects.values()],
      cells,
      missing: answers.flatMap(({ missing }) => missing),
      withoutMessages: answers.flatMap(({ withoutMessages }) => withoutMessages ?? []),
    } satisfies TokenUsageReport;
  },
  Effect.mapError((error) => new TokenUsageError({ message: error.message })),
);
