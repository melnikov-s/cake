import { Schema } from "effect";
import { ProjectTodoCreate } from "../projects/project-todos";

/** Count original human turns, not assistant chunks or tool activity. */
export const PROJECT_CHAT_TOPIC_TURNS = 12;

/** The topic a message is filed in. */
export const MessageTopic = Schema.Struct({
  id: Schema.String,
  /** From chat memory. Pi Durable does not set it. */
  title: Schema.optionalKey(Schema.String),
  /** Set by Pi Durable only, and shown nowhere. Goes with it. */
  state: Schema.optionalKey(Schema.Literals(["active", "resolved"])),
});
export interface MessageTopic extends Schema.Schema.Type<typeof MessageTopic> {}

export const ProjectChatTopic = Schema.Struct({
  /** Absent for an untitled discussion: Cake names it before creating the to-do. */
  title: Schema.optionalKey(ProjectTodoCreate.fields.title),
  inputIds: Schema.Array(Schema.String.check(Schema.isPattern(/^[1-9]\d*$/))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(PROJECT_CHAT_TOPIC_TURNS),
  ),
});
export interface ProjectChatTopic extends Schema.Schema.Type<typeof ProjectChatTopic> {}
