import { loadSkillsFromDir, type LoadSkillsResult } from "@earendil-works/pi-coding-agent";
import { materializeBuiltinSkills } from "../../agent/runtime/builtin-skills";

type SkillsOverride = (base: LoadSkillsResult) => LoadSkillsResult;

/** Bundle readable skill resources, then namespace them through Pi's public loader hook. */
export async function cakeBuiltinSkillsOverride(
  agentDir: string,
  preparedDirectory?: string,
): Promise<SkillsOverride> {
  const directory = preparedDirectory ?? (await materializeBuiltinSkills(agentDir));
  // Parse portable names/frontmatter with Pi, including disable-model-invocation.
  // The Cake-only namespace is applied after validation, not to the Markdown name.
  const bundled = loadSkillsFromDir({ dir: directory, source: "builtin" });
  const skills = bundled.skills.map((skill) => ({ ...skill, name: `cake:${skill.name}` }));
  return (base) => ({
    skills: [...skills, ...base.skills.filter((skill) => !skill.name.startsWith("cake:"))],
    diagnostics: [
      ...base.diagnostics,
      ...bundled.diagnostics,
      ...base.skills
        .filter((skill) => skill.name.startsWith("cake:"))
        .map((skill) => ({
          type: "warning" as const,
          path: skill.filePath,
          message: `Skill "${skill.name}" was not loaded: the cake: namespace is reserved for built-in Cake skills.`,
        })),
    ],
  });
}
