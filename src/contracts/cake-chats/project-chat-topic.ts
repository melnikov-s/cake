import { Schema } from "effect";
import { ProjectTodoCreate } from "../projects/project-todos";

/** Count original human turns, not assistant chunks or tool activity. */
export const PROJECT_CHAT_TOPIC_TURNS = 12;

export const ProjectChatTopic = Schema.Struct({
  title: ProjectTodoCreate.fields.title,
  inputIds: Schema.Array(Schema.String.check(Schema.isPattern(/^[1-9]\d*$/))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(PROJECT_CHAT_TOPIC_TURNS),
  ),
});
export interface ProjectChatTopic extends Schema.Schema.Type<typeof ProjectChatTopic> {}
