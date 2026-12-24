import { Effect } from "effect";
import type { ConversationSnapshot } from "../../contracts/conversations/session-contract";
import { PiAgentResources } from "../../services/pi/PiAgentResources";

/** The prompts and skills Pi would offer as commands in this folder, without a session there. */
export const promptCommands = Effect.fn("Projects.promptCommands")(function* (
  workingDirectory: string,
) {
  const { skills, promptTemplates } = yield* (yield* PiAgentResources).loadPromptResources({
    workingDirectory,
  });
  const commands: ConversationSnapshot["commands"] = [
    ...promptTemplates.map((prompt) => ({
      name: prompt.name,
      description: prompt.description,
      ...(prompt.argumentHint ? { argumentHint: prompt.argumentHint } : undefined),
      source: "prompt" as const,
      sourceInfo: {
        path: prompt.path,
        source: prompt.source,
        scope: prompt.scope,
        origin: prompt.origin,
      },
    })),
    ...skills.map((skill) => ({
      name: `skill:${skill.name}`,
      description: skill.description,
      source: "skill" as const,
      sourceInfo: {
        path: skill.path,
        source: skill.source,
        scope: skill.scope,
        origin: skill.origin,
      },
    })),
  ];
  return commands;
});
