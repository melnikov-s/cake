import { createHash } from "node:crypto";
import type { IntegrationHost } from "../../../../integration-sdk";
import { projectContext } from "../../../agent/runtime/agent-resources";
import { cakeToolPrefix } from "./conversation";

/**
 * Cake's instructions for Claude. Cake includes the project's AGENTS.md for agents that cannot
 * read it. Claude Code reads it by itself, and so do Claude's subagents, so Cake's copy goes.
 */
export async function claudeInstructions(
  host: IntegrationHost,
  workingDirectory: string,
  readsAgentsFile: boolean,
): Promise<string> {
  const { instructions, skills = [] } = await host.resources();
  const copy = readsAgentsFile ? await projectContext(workingDirectory) : "";
  return [
    copy
      ? instructions
          .split(copy)
          .join("")
          .replaceAll(/\n{3,}/g, "\n\n")
      : instructions,
    host.tools?.length
      ? `Cake's tools are named ${host.tools.map(({ name }) => cakeToolPrefix + name).join(" and ")}. Where these instructions mention \`cake\`, call ${cakeToolPrefix}cake.`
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
