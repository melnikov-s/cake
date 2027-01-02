import { Effect } from "effect";
import {
  builtinSlashCommands,
  integrationSlashCommand,
  type ConversationSnapshot,
} from "../../contracts/conversations/session-contract";
import { runtimeError } from "../../services/integrations/commands";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { isRemoteWorkspace } from "../../services/integrations/remoteWorkspace";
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

/** The commands of an agent's new session in this folder, without those that Cake carries out. */
export const commandsBeforeSession = Effect.fn("Projects.commandsBeforeSession")(function* (
  workingDirectory: string,
  integrationId = "pi",
) {
  if (integrationId === "pi") return yield* promptCommands(workingDirectory);
  const integration = yield* (yield* IntegrationRegistry).get(integrationId);
  const list = integration.commands?.bind(integration);
  if (!list) return [];
  const { skills } = isRemoteWorkspace(integration)
    ? { skills: [] }
    : yield* (yield* PiAgentResources).loadPromptResources({ workingDirectory });
  const commands = yield* Effect.tryPromise({
    try: () => list({ workingDirectory, skills }),
    catch: (cause) => runtimeError("commands", cause),
  });
  const known = new Set(builtinSlashCommands.map(({ name }) => name));
  return commands.flatMap((command) => {
    const shown = integrationSlashCommand(integrationId, command);
    if (!shown || known.has(shown.name)) return [];
    known.add(shown.name);
    return [shown];
  });
});
