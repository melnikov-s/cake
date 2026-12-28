import { Schema } from "effect";

/** Sender-authored content, distinct from the user-role input carrying it to Pi. */
export const AgentUpdateSource = Schema.Struct({
  title: Schema.String,
  href: Schema.String,
  /** A subagent that cannot finish without an answer from its parent, or from the user. */
  blocked: Schema.optionalKey(Schema.Literal(true)),
});
export interface AgentUpdateSource extends Schema.Schema.Type<typeof AgentUpdateSource> {}

/** What a subagent tells its parent while it works. */
export interface ParentMessage {
  readonly text: string;
  readonly blocked?: boolean;
}
export const parentMessageBlocked =
  "True if you cannot finish without an answer or a decision. The parent then answers you or asks the user. Leave it out for progress.";

export const AgentUpdate = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  source: AgentUpdateSource,
});
export interface AgentUpdate extends Schema.Schema.Type<typeof AgentUpdate> {}
