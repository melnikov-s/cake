import { join } from "node:path";
import { Predicate } from "effect";
import type { LoadedSkillFile } from "../../../../integration-sdk";
import type { Block, NativeEntry } from "./native";

const base = /^Base directory for this skill: (.+)\n/;

/** The skill whose text Claude Code put into this message. A command file has no directory. */
export function loadedSkill(
  content: NativeEntry["content"],
  name: string,
  by: LoadedSkillFile["by"],
): LoadedSkillFile {
  const text = Predicate.isString(content)
    ? content
    : content.flatMap((block) => (block.type === "text" ? [block.text ?? ""] : [])).join("\n");
  const directory = base.exec(text)?.[1];
  return { by, name, text, ...(directory ? { path: join(directory, "SKILL.md") } : null) };
}

/** The skill that a call of Claude's own tool runs. */
export const skillCall = ({ type, name, input }: Block) =>
  type === "tool_use" &&
  name === "Skill" &&
  Predicate.hasProperty(input, "skill") &&
  Predicate.isString(input.skill)
    ? input.skill
    : undefined;

/** The skill or prompt command that a typed message runs. */
export const typedSkill = (text: string) => /^\/([^\s]+)/.exec(text)?.[1];

/** What a command that the user typed became. Claude Code writes it right after the message. */
export function expandedEntry(entries: readonly NativeEntry[], uuid: string) {
  const next = entries[entries.findLastIndex((entry) => entry.uuid === uuid) + 1];
  return next?.role === "user" && next.synthetic ? next : undefined;
}
