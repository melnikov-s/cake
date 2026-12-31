import { Effect } from "effect";
import { ChatMemoryError, type ChatSubjectView } from "../../contracts/cake-chats/chat-memory";
import type {
  ChatMemoryControl,
  SessionMemoryControl,
  MemoryRecallStarted,
  MemoryLookup,
  MemoryReads,
} from "../../contracts/cake-chats/chat-memory-operations";
import { memoryAnswerText } from "../../contracts/cake-chats/memory-result-text";
import type { UtilityModel } from "../../contracts/conversations/session-contract";
import type { ApplicationState } from "../../services/storage/ApplicationState";
import type { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { rememberSent } from "./chatAgentMessages";
import type { RunTemporaryAgent } from "../../contracts/pi/temporary-agent";
import * as filing from "./chatMemoryFiling";
import * as recall from "./chatMemoryRecall";
import * as recallAgent from "./memoryRecallAgent";

type Services = ApplicationState | ChatMemoryStorage;

type ChatMemoryOptions = Omit<recall.RecallContext, "timeZone"> & {
  /** The user's. Defaults to that of the computer Cake runs on. */
  readonly timeZone?: () => string;
  /** Runs the agent that answers memory.recall. */
  readonly runAgent: RunTemporaryAgent;
  /** Has a question answered in the background, by `answerLookup`. */
  readonly startLookup?: (
    lookup: MemoryLookup,
    model: UtilityModel,
    signal: AbortSignal,
    toolCallId: string,
  ) => Promise<MemoryRecallStarted>;
  readonly run: <A, E>(
    effect: Effect.Effect<A, E, Services>,
    options: { readonly signal: AbortSignal },
  ) => Promise<A>;
};

/**
 * The memory of one permanent chat or side chat, for its agent. `run` is where Cake's Effects
 * become the Promises that tools need.
 */
export function makeChatMemoryControl({
  run,
  runAgent,
  startLookup,
  timeZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone,
  ...chat
}: ChatMemoryOptions): ChatMemoryControl {
  const context = () => ({ ...chat, timeZone: timeZone() });
  const control: ChatMemoryControl = {
    ...sharedControl(context, run),
    promoteTopic: (input, signal) => run(filing.promoteTopic(context(), input), { signal }),
    async recall({ background, ...question }, signal, toolCallId) {
      if (!background)
        return run(recallAgent.recall(context(), question, { control, runAgent }), { signal });
      if (!startLookup)
        throw new Error(
          "Only a chat can look things up in the background. Leave out background to get the answer here.",
        );
      const { model, turnIds } = await run(
        Effect.all({
          model: Effect.map(recallAgent.prepare(context(), question), ({ model }) => model),
          turnIds: recall.executingTurns(context()),
        }),
        { signal },
      );
      return startLookup({ question, turnIds }, model, signal, toolCallId);
    },
    currentTodoFor: (workspacePath, signal) =>
      run(filing.currentTodoFor(context(), workspacePath), { signal }),
    fileWork: (work, signal) => run(filing.fileWork(context(), work), { signal }),
    showResult: (subjectId, signal) => run(filing.showResult(context(), subjectId), { signal }),
    recordSent: (work) =>
      run(rememberSent(context(), work), { signal: new AbortController().signal }),
  };
  return control;
}

export function makeSessionMemoryControl(
  projectChatId: string,
  sessionId: string,
  memory: ChatMemoryStorage["Service"],
  allowed: Effect.Effect<boolean>,
  run: ChatMemoryOptions["run"],
) {
  const check = Effect.flatMap(allowed, (ok) =>
    ok
      ? Effect.void
      : Effect.fail(
          new ChatMemoryError({ operation: "authorize", message: "Project memory access denied" }),
        ),
  );
  return projectControl(
    projectChatId,
    {
      sessionId,
      executingTurnIds: () =>
        memory
          .latestTurn({ chatId: sessionId, projectChatId })
          .pipe(Effect.map((id) => (id ? [id] : []))),
    },
    (effect, options) => run(Effect.andThen(check, effect), options),
  );
}

/** For a subagent that only reads. `run` checks first that the project may be read. */
export function makeProjectMemoryReads(
  projectChatId: string,
  executingTurnIds: recall.RecallContext["executingTurnIds"],
  run: ChatMemoryOptions["run"],
): MemoryReads {
  const { search, query, discussed, read } = projectControl(
    projectChatId,
    { executingTurnIds },
    run,
  );
  return { search, query, discussed, read };
}

/** Holds every call to one project, whatever its input names, and leaves out all side chats. */
const projectControl = (
  projectChatId: string,
  caller: Pick<recall.RecallContext, "sessionId" | "executingTurnIds">,
  run: ChatMemoryOptions["run"],
) =>
  sharedControl(
    () => ({
      ...caller,
      scope: { chatId: projectChatId, projectChatId },
      timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
    run,
  );

function sharedControl(
  context: () => recall.RecallContext,
  run: ChatMemoryOptions["run"],
): SessionMemoryControl {
  const presented = <E, R>(subject: Effect.Effect<ChatSubjectView, E, R>) =>
    Effect.map(subject, (view) => recall.presentSubject(view, context()));
  return {
    link: (input, signal) => run(filing.link(context(), input), { signal }),
    related: (input, signal) => run(recall.related(context(), input), { signal }),
    outline: (input, signal) => run(recall.outline(context(), input), { signal }),
    health: (input, signal) => run(recall.health(context(), input), { signal }),
    setSubject: (input, signal) => run(presented(filing.setSubject(context(), input)), { signal }),
    renameTopic: (input, signal) =>
      run(presented(filing.renameTopic(context(), input)), { signal }),
    search: (input, signal) => run(recall.search(context(), input), { signal }),
    discussed: (input, signal) => run(recall.discussed(context(), input), { signal }),
    query: (input, signal) => run(recall.query(context(), input), { signal }),
    read: (input, signal) =>
      run(
        recall.read(context(), input).pipe(
          Effect.mapError((error) =>
            error.operation === "messageNotFound"
              ? new ChatMemoryError({
                  operation: error.operation,
                  message: `Unknown message ${input.messageId}`,
                })
              : error,
          ),
        ),
        { signal },
      ),
  };
}

/** Answers what the chat asked in an earlier turn. It sees what the chat could see in that turn. */
export async function answerLookup(
  options: ChatMemoryOptions,
  { question, turnIds }: MemoryLookup,
  model: UtilityModel,
  signal: AbortSignal,
) {
  const { run, runAgent, timeZone } = options;
  const asked = { ...options, executingTurnIds: () => Effect.succeed(turnIds) };
  const context = {
    ...asked,
    timeZone: timeZone?.() ?? new Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  const control = makeChatMemoryControl(asked);
  return memoryAnswerText(
    await run(recallAgent.recall(context, question, { control, runAgent, model }), { signal }),
  );
}
