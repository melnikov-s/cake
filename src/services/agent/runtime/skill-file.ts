import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** What the file tells an agent, without the header. */
export const skillInstructions = (source: string) =>
  source.slice(header.exec(source)?.[0].length ?? 0).trim();

/** The name of a skill and what its SKILL.md tells an agent, or undefined if there is no such file. */
export async function readSkillFile(path: string, agentDir: string) {
  const source = await readFile(path, "utf8").catch(() => undefined);
  if (source === undefined) return undefined;
  const metadata = header.exec(source);
  const directory = dirname(path);
  const name =
    /^name:[ \t]*["']?([^"'\r\n]+?)["']?[ \t]*$/m.exec(metadata?.[1] ?? "")?.[1] ??
    basename(directory);
  const body = skillInstructions(source);
  if (!body) return undefined;
  return {
    name: path.startsWith(join(agentDir, "cake-skills")) ? `cake:${name}` : name,
    // The words with which Pi gives a skill to its model.
    text: `References are relative to ${directory}.\n\n${body}`,
  };
}
