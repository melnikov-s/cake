import { Schema } from "effect";
import { ProjectTodoCreate } from "../projects/project-todos";

/** Count original human turns, not assistant chunks or tool activity. */
export const PROJECT_CHAT_TOPIC_TURNS = 12;

/** The durable topic a message is filed in, for opening and closing it from its heading. */
export const MessageTopic = Schema.Struct({
  id: Schema.String,
  state: Schema.Literals(["active", "resolved"]),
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
