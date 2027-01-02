import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { skillPlugins } from "../../../../src/services/integrations/builtin/claude/skill-plugins";

async function folders() {
  const root = await mkdtemp(join(tmpdir(), "cake-skill-plugins-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const env = { HOME: root };
  const project = join(root, "project");
  const data = join(root, "data");
  return {
    root,
    data,
    plugins: (skills: Parameters<typeof skillPlugins>[3]) =>
      skillPlugins(env, data, project, skills),
    async skill(name: string, text = "Do it.", folder = name) {
      const directory = join(root, "skills", folder);
      await mkdir(directory, { recursive: true });
      const path = join(directory, "SKILL.md");
      await writeFile(path, `---\nname: ${folder}\ndescription: Old\n---\n${text}\n`);
      return { name, description: 'Says "hi": twice', path };
    },
  };
}

it("keeps a skill's files beside it, and the skill out of Claude's own list", async () => {
  const { plugins, skill, root } = await folders();
  const notes = await skill("notes", "Read guide.md first.");
  await writeFile(join(root, "skills", "notes", "guide.md"), "The guide");
  const own = await skill("cake:prototype-ui", "Show five.", "prototype-ui");

  const [cake, user, ...others] = await plugins([notes, own]);
  expect(others).toEqual([]);
  const copy = join(user!.path, "skills", "notes");
  expect(await readFile(join(copy, "guide.md"), "utf8")).toBe("The guide");
  expect(await readFile(join(copy, "SKILL.md"), "utf8")).toBe(
    `---\nname: "notes"\ndescription: "Says \\"hi\\": twice"\ndisable-model-invocation: true\n---\nReferences are relative to ${join(root, "skills", "notes")}.\n\nRead guide.md first.\n`,
  );
  expect(await readdir(join(cake!.path, "skills"))).toEqual(["prototype-ui"]);
  expect(
    await Promise.all(
      [cake!, user!].map(
        async ({ path }) =>
          JSON.parse(await readFile(join(path, ".claude-plugin", "plugin.json"), "utf8")).name,
      ),
    ),
  ).toEqual(["cake", "skill"]);
});

it("leaves out what Claude Code reads itself and a name that is no folder name", async () => {
  const { plugins, skill, root } = await folders();
  const linked = await skill("linked");
  const same = await skill("same-name");
  await mkdir(join(root, ".claude", "skills", "same-name"), { recursive: true });
  await symlink(join(root, "skills", "linked"), join(root, ".claude", "skills", "linked"));
  const outside = { ...(await skill("outside")), name: "../outside" };
  const gone = { name: "gone", description: "", path: join(root, "gone", "SKILL.md") };

  const [only, ...others] = await plugins([linked, same, outside, gone]);
  expect(others).toEqual([]);
  expect(await readdir(join(only!.path, "skills"))).toEqual(["same-name"]);
  expect(await plugins([linked, gone])).toEqual([]);
});

it("gives a changed skill a new folder and keeps the one that another session uses", async () => {
  const { plugins, skill, data } = await folders();
  const kept = () => readdir(join(data, "skill-plugins"));
  const first = await plugins([await skill("notes", "One")]);
  expect(await Promise.all([1, 2].map(async () => plugins([await skill("notes", "One")])))).toEqual(
    [first, first],
  );
  expect(await kept()).toHaveLength(1);

  const second = await plugins([await skill("notes", "Two")]);
  expect(second).not.toEqual(first);
  expect(await kept()).toHaveLength(2);

  const [old] = await kept();
  const longAgo = new Date(Date.now() - 31 * 24 * 60 * 60_000);
  await utimes(join(data, "skill-plugins", old!), longAgo, longAgo);
  await plugins([await skill("notes", "Three")]);
  expect(await kept()).not.toContain(old);
});
