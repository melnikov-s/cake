import { Effect, FileSystem, Option, Path } from "effect";
import { CAKE_CHAT_TODO_SCOPE } from "../../contracts/projects/project-todos";
import { Dictation } from "../../services/dictation/Dictation";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { todoScopeOf } from "../cake-chats/chatMemory";
import * as projectTodos from "../projects/projectTodos";

const maximumInstructionCharacters = 6_000;
const maximumTodos = 60;
const maximumFiles = 60;

/** What a project's own files call things. A file that cannot be read is left out. */
const projectFiles = Effect.fn("Application.projectFiles")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const read = (name: string) => fs.readFileString(path.join(directory, name));
  return yield* Effect.all({
    instructions: read("AGENTS.md").pipe(
      Effect.catch(() => read("CLAUDE.md")),
      Effect.orElseSucceed(() => ""),
    ),
    files: fs.readDirectory(directory).pipe(
      Effect.map((names) => names.filter((name) => !name.startsWith("."))),
      Effect.orElseSucceed((): string[] => []),
    ),
  });
});

/** Names that a conversation is likely to use. Only reads what the conversation may see. */
export const messageNames = Effect.fn("Application.messageNames")(function* (
  sessionId: string,
  directory: string | undefined,
) {
  const { projects } = (yield* ApplicationState).snapshot();
  const worktree =
    directory === undefined
      ? undefined
      : (yield* (yield* ManagedWorktrees).records()).find(
          ({ worktreePath }) => worktreePath === directory,
        );
  const chatScope = yield* todoScopeOf(sessionId);
  const projectPath = chatScope ?? worktree?.projectPath ?? directory;
  const project = projects.find(({ path }) => path === projectPath);
  // A side chat of Cake Chat has no project. It gets no other project's to-dos.
  const scope = project?.path ?? (chatScope === undefined ? undefined : CAKE_CHAT_TODO_SCOPE);
  const root = worktree && directory ? directory : project?.path;
  const { instructions, files } =
    root !== undefined && (yield* (yield* ProjectAccess).isAllowed(root))
      ? yield* projectFiles(root)
      : { instructions: "", files: [] };
  const todos = scope === undefined ? [] : (yield* projectTodos.list(scope)).items;
  const vocabulary = yield* Effect.serviceOption(Dictation).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed([]),
        onSome: (dictation) =>
          dictation.listVocabulary({ limit: 50 }).pipe(
            Effect.map(({ entries }) => entries.map(({ text }) => text)),
            Effect.orElseSucceed(() => []),
          ),
      }),
    ),
  );
  return {
    projects: project
      ? [project.name]
      : chatScope === undefined
        ? []
        : projects.map(({ name }) => name),
    vocabulary,
    openTodos: todos
      .filter(({ state }) => state === "open")
      .slice(-maximumTodos)
      .map(({ title }) => title),
    files: files.slice(0, maximumFiles),
    projectInstructions: instructions.slice(0, maximumInstructionCharacters),
  };
});
