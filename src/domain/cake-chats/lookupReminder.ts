import { Option, Schema } from "effect";
import type { IntegrationToolOutput } from "../../integration-sdk";

const limitTokens = 10_000;
const charactersPerToken = 4;

/** Commands that answer with what another agent wrote, not with something looked up here. */
const answers = new Set(["memory.recall", "subagents.run", "subagents.parallel", "subagents.wait"]);
const CakeCall = Schema.Struct({
  command: Schema.String,
  input: Schema.optional(Schema.Struct({ ref: Schema.optional(Schema.String) })),
});
const isReport = (cakeCall: IntegrationToolOutput["cakeCall"]) => {
  const call = Option.getOrUndefined(Schema.decodeUnknownOption(CakeCall)(cakeCall));
  if (!call) return false;
  return (
    answers.has(call.command) ||
    (call.command === "messages.read" && call.input?.ref?.startsWith("cake://subagent/") === true)
  );
};

export const lookupReminder =
  "<cake-reminder>You have looked up a lot in this turn, and this chat rereads all of it at every step. Judge again: finish if the end is near, otherwise hand off the rest with what you found, to subagents.start (code, commands) or memory.recall (past conversations).</cake-reminder>";

/**
 * A permanent chat rereads its whole context at every step, so long lookups are cheaper in a
 * subagent. This counts what the tools of one turn put into the context, and says when to judge
 * again who does the rest.
 */
export function makeLookupReminder() {
  let tokens = 0;
  return {
    startTurn() {
      tokens = 0;
    },
    /** The reminder to put after this output, once for every `limitTokens`. */
    count({ text, cakeCall }: IntegrationToolOutput) {
      if (isReport(cakeCall)) return undefined;
      tokens += text.length / charactersPerToken;
      if (tokens < limitTokens) return undefined;
      tokens = 0;
      return lookupReminder;
    },
  };
}
