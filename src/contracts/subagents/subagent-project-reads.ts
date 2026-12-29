import type { Effect } from "effect";
import type { MemoryReads } from "../cake-chats/chat-memory-operations";
import type { ProjectTodoReads } from "../projects/project-todos";

/** What a read-only subagent may look up in its own project. It holds nothing that can write. */
export interface SubagentProjectReads {
  readonly todos: ProjectTodoReads;
  /** Absent in a host without saved dialogue. */
  readonly memory?: MemoryReads;
}

/** Undefined for a project that the parent does not belong to. */
export type SubagentProjectReadsFactory = (
  projectPath: string,
  /** The subagent's own unfinished turns, which a search leaves out. */
  executingTurnIds: () => Effect.Effect<readonly string[]>,
) => SubagentProjectReads | undefined;
