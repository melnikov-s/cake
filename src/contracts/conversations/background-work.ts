import { Schema } from "effect";

/** What an agent left running in the background. It ends with the agent's session. */
export const BackgroundWork = Schema.Struct({
  /** Background agents, or a turn that the agent began by itself. */
  agents: Schema.Boolean,
  commands: Schema.Boolean,
});
export interface BackgroundWork extends Schema.Schema.Type<typeof BackgroundWork> {}

/** For a user who switches the model by hand. A switch that would stop work answers with that
 * work and changes nothing, until it is repeated with this. */
export const stopWorkField = { stopWork: Schema.optionalKey(Schema.Literal(true)) };

export const describeBackgroundWork = ({ agents, commands }: BackgroundWork) =>
  [agents && "background agents", commands && "background commands"].filter(Boolean).join(" and ");
