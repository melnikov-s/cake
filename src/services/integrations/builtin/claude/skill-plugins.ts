import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { SdkPluginConfig } from "@anthropic-ai/claude-agent-sdk";
import type { IntegrationSkill } from "../../../../integration-sdk";
import { skillInstructions } from "../../../agent/runtime/skill-file";
import { configDirectory } from "./program";

const skillName = /^(?:cake:)?(\w[\w-]*)$/;
const cakeSkill = /^cake:/;
const unusedFor = 30 * 24 * 60 * 60_000;

/** Claude Code puts the plugin's name before the name of a skill, and into its description. */
export const pluginCommand = ({ name }: Pick<IntegrationSkill, "name">) =>
  cakeSkill.test(name) ? name : `skill:${name}`;
export const withoutPluginName = (command: string, description: string) =>
  /^(?:skill|cake):/.test(command) ? description.replace(/^\((?:skill|cake)\) /, "") : description;

/** Claude Code reads the real folder of a skill once, and Cake's copy would show it twice. */
async function claudeFinds(env: NodeJS.ProcessEnv, workingDirectory: string, directory: string) {
  const own = [configDirectory(env), join(workingDirectory, ".claude")].map((parent) =>
    realpath(join(parent, "skills", basename(directory))).catch(() => undefined),
  );
  return (await Promise.all(own)).includes(await realpath(directory));
}

async function prepared(
  env: NodeJS.ProcessEnv,
  workingDirectory: string,
  { name, description, path }: IntegrationSkill,
) {
  const folder = skillName.exec(name)?.[1];
  if (!folder) return [];
  const directory = dirname(path);
  try {
    const text = skillInstructions(await readFile(path, "utf8"));
    const whole = basename(path) === "SKILL.md";
    if (!text || (whole && (await claudeFinds(env, workingDirectory, directory)))) return [];
    const files = whole ? (await readdir(directory)).filter((file) => file !== "SKILL.md") : [];
    return [
      {
        plugin: cakeSkill.test(name) ? "cake" : "skill",
        folder,
        directory,
        files: files.toSorted(),
        // Only for the user: in Claude's own list, every one of them would take up context.
        content: `---\nname: ${JSON.stringify(folder)}\ndescription: ${JSON.stringify(description)}\ndisable-model-invocation: true\n---\nReferences are relative to ${directory}.\n\n${text}\n`,
      },
    ];
  } catch {
    // It was removed or can't be read. The others still work.
    return [];
  }
}
type PreparedSkill = Awaited<ReturnType<typeof prepared>>[number];

async function write(target: string, skills: readonly PreparedSkill[]) {
  for (const plugin of new Set(skills.map((skill) => skill.plugin))) {
    await mkdir(join(target, plugin, ".claude-plugin"), { recursive: true, mode: 0o700 });
    await writeFile(
      join(target, plugin, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: plugin, version: "1.0.0", description: "Skills from Cake" }),
    );
  }
  for (const { plugin, folder, directory, files, content } of skills) {
    const copy = join(target, plugin, "skills", folder);
    await mkdir(copy, { recursive: true });
    await writeFile(join(copy, "SKILL.md"), content);
    for (const file of files) await symlink(join(directory, file), join(copy, file));
  }
}

async function removeUnused(parent: string) {
  for (const name of await readdir(parent)) {
    const path = join(parent, name);
    const used = await stat(path).catch(() => undefined);
    if (used && Date.now() - used.mtimeMs > unusedFor) await rm(path, { recursive: true });
  }
}

/**
 * Gives Claude Code the skills that it doesn't find by itself, as plugins: that way the user can
 * type `/skill:name`, and Claude Code runs it like any other. A set of skills has its own folder
 * that never changes, because several sessions can be using it.
 */
export async function skillPlugins(
  env: NodeJS.ProcessEnv,
  dataDir: string | undefined,
  workingDirectory: string,
  skills: readonly IntegrationSkill[],
): Promise<SdkPluginConfig[]> {
  if (!dataDir) return [];
  const known = new Map<string, PreparedSkill>();
  for (const skill of (
    await Promise.all(skills.map((skill) => prepared(env, workingDirectory, skill)))
  ).flat()) {
    const key = `${skill.plugin}:${skill.folder}`;
    if (!known.has(key)) known.set(key, skill);
  }
  const all = [...known.values()];
  if (!all.length) return [];
  const parent = join(dataDir, "skill-plugins");
  const hash = createHash("sha256").update(JSON.stringify(all)).digest("hex").slice(0, 32);
  const target = join(parent, hash);
  const now = new Date();
  const exists = await utimes(target, now, now).then(
    () => true,
    () => false,
  );
  if (!exists) {
    const draft = join(parent, `${hash}.${randomUUID()}`);
    await write(draft, all);
    await rename(draft, target).catch(async (error) => {
      await rm(draft, { recursive: true });
      // Another session was first.
      if (!(await stat(target).catch(() => undefined))) throw error;
    });
    await removeUnused(parent);
  }
  return [...new Set(all.map(({ plugin }) => plugin))]
    .toSorted()
    .map((plugin) => ({ type: "local", path: join(target, plugin) }));
}
