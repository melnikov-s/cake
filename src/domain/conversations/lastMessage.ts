import { Effect } from "effect";
import type { ProjectSessionLocation } from "../../contracts/project-sessions/project-session-data";
import { listOriginals, readOriginal } from "../../services/integrations/history-sources";

/** How much of a last message a notice has itself. The rest is behind its link. */
const EXCERPT = 1_500;
/** Assistant messages that only call tools have no text. */
const LOOK_BACK = 20;

export interface LastMessage {
  /** Of any message, so that a prompt without an answer counts as new activity too. */
  readonly newest: string;
  readonly text?: string;
  readonly ref?: string;
}

/** The last thing a session said, read from its saved history without opening it. */
export const lastMessage = Effect.fn("Conversations.lastMessage")(function* (
  sessionId: string,
  {
    workingDirectory,
    sessionDirectory,
  }: Pick<ProjectSessionLocation, "workingDirectory" | "sessionDirectory">,
) {
  const target = { sessionId, workingDirectory, sessionDirectory };
  const last = Effect.fnUntraced(function* (
    roles: readonly ("user" | "assistant")[],
    count: number,
  ) {
    const { total } = yield* listOriginals(target, { sessionId, roles, limit: 1 });
    if (!total) return [];
    const offset = Math.max(0, total - count);
    return (yield* listOriginals(target, { sessionId, roles, offset, limit: count })).messages;
  });
  const newest = (yield* last(["user", "assistant"], 1)).at(-1)?.entryId ?? "none";
  for (const { entryId, ref } of (yield* last(["assistant"], LOOK_BACK)).toReversed()) {
    const text = (yield* readOriginal(target, { entryId, maxChars: 20_000 })).text.trim();
    if (text) return { newest, text, ref } satisfies LastMessage;
  }
  return { newest } satisfies LastMessage;
});

export const excerpt = (text: string) =>
  text.length > EXCERPT
    ? `${text.slice(0, EXCERPT)}… [cut at ${EXCERPT} characters; the session has all of it]`
    : text;
