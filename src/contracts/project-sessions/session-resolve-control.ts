import { Schema } from "effect";
import { PROJECT_TODO_AUTO_COMPLETION_RULE } from "../projects/project-todos";

export const SessionResolveInput = Schema.Struct({
  targets: Schema.Array(
    Schema.Struct({
      kind: Schema.Literal("project"),
      sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(10000)),
  resolved: Schema.Boolean,
});
export interface SessionResolveInput extends Schema.Schema.Type<typeof SessionResolveInput> {}

export const sessionResolveDefinition = {
  command: "sessions.resolve",
  topic: "sessions",
  summary: "Resolve/restore explicit targets",
  guidance: [
    "Never stops work: a target that is still replying is rejected unchanged. Retry after its reply finishes; do not abort it to resolve it.",
    "Once no open session uses a managed worktree, Cake deletes its folder, merged or not. Unmerged work stays on its branch, and Restore recreates the folder from it. cleanupFailures names each folder that Cake kept and why, such as uncommitted or unknown ignored files; the sessions are resolved all the same.",
    `${PROJECT_TODO_AUTO_COMPLETION_RULE} Resolving all actual session associations completes linked to-dos in Project Chat and global Cake Chat lists. Source/report links do not block completion; source-only items stay open. Restore reopens session-linked Done, except Human Done. Human Mark done resolves required linked sessions first; agent to-do edits never resolve sessions.`,
  ],
} as const;
