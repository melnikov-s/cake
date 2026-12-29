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

/** One command or agent that a session left running. */
export const BackgroundJob = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  /** What the agent said that it does, or else the start of its command. Absent if Cake doesn't
   * know either. */
  description: Schema.optionalKey(Schema.String),
  /** `queued` only where Cake knows that it waits. A quiet job is still running. */
  state: Schema.Literals(["running", "queued"]),
  /** When it began to run or to wait, in milliseconds. */
  since: Schema.optionalKey(Schema.Number),
  hasOutput: Schema.optionalKey(Schema.Boolean),
  /** Cake knows the command that it runs, or the task of an agent. The text can be long and this
   * list is sent often, so it is read apart. */
  runs: Schema.optionalKey(Schema.Literals(["command", "task"])),
});
export interface BackgroundJob extends Schema.Schema.Type<typeof BackgroundJob> {}

export const BACKGROUND_OUTPUT_MAX_LENGTH = 64 * 1024;
/** The end of what a job wrote, as plain text that nobody checked. */
export const BackgroundJobOutput = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(BACKGROUND_OUTPUT_MAX_LENGTH)),
});
export interface BackgroundJobOutput extends Schema.Schema.Type<typeof BackgroundJobOutput> {}

export const BACKGROUND_COMMAND_MAX_LENGTH = 16_000;
/** The command or task that a job runs, as plain text that nobody checked. */
export const BackgroundJobCommand = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(BACKGROUND_COMMAND_MAX_LENGTH)),
  /** It was longer. This is its start. */
  cut: Schema.optionalKey(Schema.Literal(true)),
});
export interface BackgroundJobCommand extends Schema.Schema.Type<typeof BackgroundJobCommand> {}

/** When each job last wrote something, in milliseconds, by job. */
export const BackgroundOutputTimes = Schema.Record(Schema.String, Schema.Number);
export type BackgroundOutputTimes = Schema.Schema.Type<typeof BackgroundOutputTimes>;
