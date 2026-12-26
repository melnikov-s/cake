import { Effect } from "effect";
import type { ChatSubjectView } from "../../contracts/cake-chats/chat-memory";
import type { ChatMemoryControl } from "../../contracts/cake-chats/chat-memory-operations";
import type { ApplicationState } from "../../services/storage/ApplicationState";
import type { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { rememberSent } from "./chatAgentMessages";
import type { RunTemporaryAgent } from "../../contracts/pi/temporary-agent";
import * as filing from "./chatMemoryFiling";
import * as recall from "./chatMemoryRecall";
import * as memoryAsk from "./memoryAsk";

type Services = ApplicationState | ChatMemoryStorage;

/**
 * The memory of one permanent chat or side chat, for its agent. `run` is where Cake's Effects
 * become the Promises that tools need.
 */
export function makeChatMemoryControl({
  run,
  runAgent,
  timeZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone,
  ...chat
}: Omit<recall.RecallContext, "timeZone"> & {
  /** The user's. Defaults to that of the computer Cake runs on. */
  readonly timeZone?: () => string;
  /** Runs the agent that answers memory.ask. */
  readonly runAgent: RunTemporaryAgent;
  readonly run: <A, E>(
    effect: Effect.Effect<A, E, Services>,
    options: { readonly signal: AbortSignal },
  ) => Promise<A>;
}): ChatMemoryControl {
  const context = () => ({ ...chat, timeZone: timeZone() });
  const presented = <E, R>(subject: Effect.Effect<ChatSubjectView, E, R>) =>
    Effect.map(subject, (view) => recall.presentSubject(view, context()));
  const control: ChatMemoryControl = {
    setSubject: (input, signal) => run(presented(filing.setSubject(context(), input)), { signal }),
    renameTopic: (input, signal) =>
      run(presented(filing.renameTopic(context(), input)), { signal }),
    promoteTopic: (input, signal) => run(filing.promoteTopic(context(), input), { signal }),
    search: (input, signal) => run(recall.search(context(), input), { signal }),
    discussed: (input, signal) => run(recall.discussed(context(), input), { signal }),
    ask: (input, signal) => run(memoryAsk.ask(context(), input, { control, runAgent }), { signal }),
    query: (input, signal) => run(recall.query(context(), input), { signal }),
    read: (input, signal) => run(recall.read(context(), input), { signal }),
    todoForSession: (workspacePath, signal) =>
      run(filing.todoForSession(context(), workspacePath), { signal }),
    fileWork: (work, signal) => run(filing.fileWork(context(), work), { signal }),
    recordSent: (work) =>
      run(rememberSent(context(), work), { signal: new AbortController().signal }),
  };
  return control;
}
