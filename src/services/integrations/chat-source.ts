import type { ExplicitCakeModelSelection } from "../../contracts/model-presets/cake-model-selection";
import type {
  IntegrationToolOutput,
  LimitShell,
  LoadedSkillFile,
  ReplyContext,
} from "../../integration-sdk";

/** Given to an ordinary session that a permanent chat or one of its side chats runs on. */
export interface ChatSourceRuntime {
  /** The chat's address. Tools know the session by it, because the session can be replaced. */
  readonly address: string;
  /**
   * Everything Cake adds to the system prompt, sent as it is on every open. Text that is composed
   * again could differ, and any difference throws away the prompt cache of the whole session.
   * Left out for a fork, which keeps the prompt it was copied with.
   */
  readonly instructions?: string;
  /** The instructions say that the user talks with the agent, so no message has to, and they come first. */
  readonly voice?: true;
  /** Whether the agent has the file editing tools. */
  readonly editsFiles: boolean;
  /** Why the agent may only read, or close to-dos and sessions, at the moment, or undefined. Asked before a tool runs. */
  readonly refusal: () => Promise<string | undefined>;
  /**
   * Asked after each step of a reply that has more to do. It answers true once the model could not
   * hold another step, not at the configured limit. The reply then ends there and the chat finishes
   * it in a new session. Pi and Claude ask, and never compact by themselves.
   * Claude also asks when a request was refused as too long. Other integrations do not ask.
   */
  readonly continueElsewhere: (context: ReplyContext | "exceeded") => boolean;
  /**
   * Told what each tool gave the agent. Answers with a reminder to put after the result when the
   * agent has looked up a lot in this turn, or with the time limit of a background command. Pi and
   * Claude tell it. Antigravity can't add to the results of its own tools.
   */
  readonly afterTool: (output: IntegrationToolOutput) => string | undefined;
  /** Gives the shell that the agent's commands run in, which stops them at the time limit. */
  readonly limitShell: LimitShell;
  /**
   * Told when a skill was run in a way that its rows do not show. Claude Code has a tool for skills
   * and expands the user's commands by itself. Other integrations open the skill's file.
   */
  readonly skillLoaded: (skill: LoadedSkillFile) => void;
  /** Chooses the chat's model. The session itself keeps the one it has. */
  readonly setModel: (model: ExplicitCakeModelSelection) => Promise<void>;
}
