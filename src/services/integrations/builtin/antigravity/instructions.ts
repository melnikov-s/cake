import { createHash } from "node:crypto";
import type { IntegrationHost } from "../../../../integration-sdk";
import { projectContext } from "../../../agent/runtime/agent-resources";

export const cakeToolPrefix = "mcp_cake_";

/**
 * Cake's instructions for Antigravity. Antigravity loads `AGENTS.md` and `GEMINI.md` by itself,
 * so Cake removes its duplicate copy of the project's `AGENTS.md`.
 */
export async function antigravityInstructions(
  host: IntegrationHost,
  workingDirectory: string,
): Promise<string> {
  const { instructions, skills = [] } = await host.resources();
  const copy = await projectContext(workingDirectory);
  return [
    copy
      ? instructions
          .split(copy)
          .join("")
          .replaceAll(/\n{3,}/g, "\n\n")
      : instructions,
    host.tools?.length
      ? `Cake's tools are exposed by the \`cake\` MCP server as ${host.tools.map(({ name }) => `${cakeToolPrefix}${name}`).join(" and ")}. Where these instructions mention \`cake\`, call ${cakeToolPrefix}cake.`
      : "",
    skills.length
      ? [
          "<cake_skills>",
          "Before a task that one of these describes, read its file and follow it.",
          ...skills.map(({ name, description, path }) => `- ${name}: ${description} (${path})`),
          "</cake_skills>",
        ].join("\n")
      : "",
  ]
    .map((text) => text.trim())
    .filter(Boolean)
    .join("\n\n");
}

export const fingerprint = (instructions: string) =>
  createHash("sha256").update(instructions).digest("hex");
