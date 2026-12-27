import { MessageReference } from "./message-reference";
import { Schema } from "effect";

const CompletionKind = Schema.Literals(["ready", "blocked", "investigation", "agent-review"]);
export const CompletionInboxItem = Schema.Struct({
  id: Schema.String,
  coordinatorSessionId: Schema.String,
  sessionId: Schema.String,
  title: Schema.String.check(Schema.isMaxLength(500)),
  resultMessageRef: Schema.optionalKey(MessageReference),
  /** Original handoff payload only when no Pi message reference exists; never a transcript mirror. */
  resultText: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(100_000))),
  references: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(6000))),
  summary: Schema.String.check(Schema.isMaxLength(500)),
  reportedAt: Schema.String,
  kind: CompletionKind,
  /** The session was resolved or its review released, so this result must not be announced again. */
  closed: Schema.optionalKey(Schema.Boolean),
});
export interface CompletionInboxItem extends Schema.Schema.Type<typeof CompletionInboxItem> {}
