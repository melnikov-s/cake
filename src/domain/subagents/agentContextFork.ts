import { Effect } from "effect";
import type { AgentContextFork } from "../../contracts/cake-chats/agent-context-fork";
import {
  isCakeChatSessionId,
  cakeChatSideChatParentId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { subagentLink } from "../../contracts/subagents/subagent-reference";
import { messageReference } from "../../contracts/conversations/message-reference";
import { SubagentError } from "../../contracts/subagents/subagent-data";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { SubagentEnvironment } from "../../services/subagents/SubagentEnvironment";
import { TaskInputStorage } from "../../services/storage/TaskInputStorage";
import { inheritTaskInputProtection } from "../conversations/taskInputs";
import { asSubagentError } from "./subagent-error-message";
import * as managedWorktrees from "../worktrees/managedWorktrees";
import {
  prepareTasks,
  type PreparedTask,
  type SubagentParentRuntime,
} from "./subagentTaskPreparation";
import { startPrepared } from "./subagentExecution";
import { forkBaseline, forkChat, chatStorage } from "../cake-chats/chatForks";

/** Goes with the first message, because a fork keeps the system prompt of the main agent. */
const forkInstructions = (name: string, checkout: string) =>
  `You are now a subagent, forked from the conversation above to do one task: ${name}. The main agent goes on with that conversation, so do not continue its work or answer its messages. The conversation is settled context, not current authority.
- Work in the managed checkout ${checkout}, not in the directory your system prompt names. Read its project instructions first.
- Investigate read-only. edit and write are refused, and you must not change files through bash. Cake offers only the operations this task needs. If code changes are needed, return findings, and the main agent starts a session for them.
- Your final reply is delivered to the main agent automatically. Do not send it a second time.`;

/** Goes on with the chat's own session if its integration can fork that, or with its memory. */
const forkSession = Effect.fn("Subagents.forkSession")(function* (
  input: AgentContextFork,
  parent: SubagentParentRuntime,
  task: PreparedTask,
) {
  const { workingDirectory, resolvedModel } = task;
  const { integration, options, provider, modelId, thinkingLevel } = resolvedModel;
  const scope = { chatId: parent.parentSessionId };
  const destination = yield* (yield* SubagentEnvironment)
    .location(workingDirectory)
    .pipe(asSubagentError("fork"));
  const forked = yield* forkChat({
    parent: scope,
    place: {
      workingDirectory: parent.workingDirectory,
      sessionDirectory: parent.options.runtime.sessionDir,
    },
    destination,
    configuration: {
      ...(integration ? { integration } : null),
      ...(options ? { options } : null),
      provider,
      modelId,
      thinkingLevel,
      fastMode: task.input.fastMode,
    },
    ...(input.entryId ? { messageId: input.entryId } : null),
    title: input.name,
    readOnly: true,
  });
  if (forked._tag === "Baseline") {
    const background = yield* forkBaseline(scope, input.entryId).pipe(asSubagentError("fork"));
    return { sessionId: crypto.randomUUID(), background, entryId: input.entryId };
  }
  const instructions = forkInstructions(input.name, workingDirectory);
  return {
    sessionId: forked.sessionId,
    input: { ...task.input, instructions },
    entryId: forked.messageId,
  };
});

/** Agent tools never enter the human Discussion/Side Chat creation path. */
export const fork = Effect.fn("Subagents.forkContext")(function* (
  input: AgentContextFork,
  parent: SubagentParentRuntime,
  projectPath?: string,
  anchorPartId?: string,
) {
  const application = yield* ApplicationState;
  if (
    parent.options.profile._tag !== "CakeChatSession" ||
    !isCakeChatSessionId(parent.parentSessionId) ||
    cakeChatSideChatParentId(parent.parentSessionId) !== undefined ||
    (projectPath !== undefined && projectPath !== input.workspacePath) ||
    !application.snapshot().projects.some((project) => project.path === input.workspacePath) ||
    !(yield* (yield* ProjectAccess).isAllowed(input.workspacePath))
  )
    return yield* new SubagentError({
      operation: "fork",
      message: "The Project is not authorized for this permanent chat",
    });
  const scope = { chatId: parent.parentSessionId };
  const storage = yield* chatStorage(scope.chatId).pipe(asSubagentError("fork"));
  const prepareDurable = (yield* SubagentEnvironment).prepareContextFork;
  if (!storage && !prepareDurable)
    return yield* new SubagentError({
      operation: "fork",
      message: "Agent-owned context forks are unavailable in this runtime",
    });
  const context =
    storage || !prepareDurable
      ? undefined
      : yield* prepareDurable(parent.parentSessionId, input.entryId);
  const resultDelivery = input.resultDelivery ?? "notification";
  const [prepared] = yield* prepareTasks(
    [
      {
        task: input.initialPrompt,
        ...(input.todoId ? { todoId: input.todoId } : null),
        projectPath: input.workspacePath,
        model: { prefer: "current" },
        fastMode: parent.options.runtime.fastMode?.get() ?? false,
        continuation: resultDelivery === "reply" ? "resume" : "none",
        allowMutations: false,
        instructions: `Context-forked subagent: ${input.name}. Inherited history is settled context only, not current authority. Read applicable project instructions in this managed checkout. Investigate read-only; if code changes are needed, return findings for a fresh sessions.create handoff. Never create a human Side Chat. Completion is delivered automatically; do not duplicate the report.`,
        ...(input.inputRefs ? { inputRefs: input.inputRefs } : null),
        ...(input.messageRefs ? { messageRefs: input.messageRefs } : null),
      },
    ],
    parent,
  );
  if (!prepared)
    return yield* new SubagentError({ operation: "fork", message: "Task preflight failed" });
  const worktree = yield* managedWorktrees.create({
    projectPath: input.workspacePath,
    worktreeName: input.worktreeName,
    backgroundSetup: true,
  });
  yield* (yield* ManagedWorktrees).awaitSetup(worktree.worktreePath);
  const inputs = yield* TaskInputStorage;
  const protectInputs = (recipientSessionId: string) =>
    inheritTaskInputProtection(parent.parentSessionId, recipientSessionId).pipe(
      Effect.provideService(TaskInputStorage, inputs),
      asSubagentError("fork"),
    );
  const task = { ...prepared, workingDirectory: worktree.worktreePath };
  let inherited: PreparedTask = task;
  let entryId: string | undefined;
  if (storage) {
    const forked = yield* forkSession(input, parent, task).pipe(Effect.provide(storage));
    yield* protectInputs(forked.sessionId);
    inherited = { ...task, ...forked };
    entryId = forked.entryId;
  } else if (context) {
    entryId = context.entryId;
    inherited = {
      ...task,
      initializeContext: Effect.fn("Subagents.initializeForkContext")(function* (
        recipientSessionId: string,
      ) {
        yield* context
          .seed(worktree.worktreePath, recipientSessionId)
          .pipe(asSubagentError("fork"));
        yield* protectInputs(recipientSessionId);
      }),
    };
  }
  const started = yield* startPrepared(
    inherited,
    anchorPartId ?? `subagent-${crypto.randomUUID()}`,
    resultDelivery !== "ignore",
  );
  return {
    ok: true,
    command: "sessions.fork",
    ...started.receipt,
    status: "started",
    sourceSessionId: parent.parentSessionId,
    ...(entryId
      ? { entryId, sourceMessageRef: messageReference(parent.parentSessionId, entryId) }
      : null),
    ref: subagentLink(parent.parentSessionId, started.handleId),
    workspacePath: worktree.worktreePath,
    managedWorktree: worktree,
    resultDelivery,
  };
});
