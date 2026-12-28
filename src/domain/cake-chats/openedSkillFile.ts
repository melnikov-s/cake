import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { UiPart } from "../../contracts/conversations/session-contract";

/** A shell command that prints a file. `sed -i` and a redirect write one. */
const printed =
  /(?:^|[\s;&|"'(])(?:cat|bat|head|tail|nl|less|sed(?!\s+-i))\s[^;&|<>\n]*?["']?([^\s"';&|<>]*\/SKILL\.md)\b(?![^;&|\n]*>)/;

/**
 * The SKILL.md that an agent opened in this finished step. That is how an agent runs a skill,
 * unless its integration has a tool for it.
 */
export function openedSkillFile(part: UiPart, workingDirectory: string): string | undefined {
  if (part.kind !== "tool" || part.state !== "success") return undefined;
  const path =
    part.name === "read"
      ? part.filePath
      : part.name === "bash"
        ? printed.exec(part.input)?.[1]
        : undefined;
  if (!path || !/(?:^|[\\/])SKILL\.md$/.test(path)) return undefined;
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(workingDirectory, path);
}
