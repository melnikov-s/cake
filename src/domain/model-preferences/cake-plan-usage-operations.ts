import { Schema } from "effect";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import type { CakeOperationOptions } from "../../contracts/agent/cake-operation-options";
import { AgentPlanUsage } from "../../contracts/models/plan-usage";
import { toJsonValue } from "../../utils/to-json-value";

export function createPlanUsageOperations(
  read: NonNullable<CakeOperationOptions["planUsage"]>,
): CakeOperationDefinition[] {
  return [
    {
      command: "models.plan-usage",
      topic: "models",
      summary: "How much of each subscription plan is used, and when its limits reset",
      inputSchema: Schema.Struct({}),
      outputSchema: Schema.Struct({ plans: Schema.Array(AgentPlanUsage) }),
      examples: [{}],
      result:
        "{plans}: id, name, readAt and status. read: limits, each with name, usedPercent (100 is used up), and scope and resetsAt when known. unavailable: reason, and page for the user when there is one.",
      guidance: [
        "id is the integration that runs on the plan; openai-codex reports the Codex program’s plan for both cake.codex and Pi’s provider (which may be signed in separately). A plan can have several limits; the fullest one that covers your model stops it first. scope names the models a limit covers.",
        "Read-only and without a model turn. An answer is reused for two minutes, also a failure, so calling again sooner changes nothing. See readAt. A first read can take a minute.",
        "unavailable means unknown, not used up. An integration that is off, an API key and a plan without limits are not listed.",
        "note says when the numbers can belong to another account than the one Cake's models use. Pass that on when you report or act on them.",
      ],
      execute: async (_input, { signal }) => toJsonValue({ plans: await read(signal) }),
    },
  ];
}
