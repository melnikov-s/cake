import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, ManagedRuntime } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import type { WidgetTemplateDraft } from "../../../../src/contracts/widgets/widget-template-library";
import { WidgetTemplates } from "../../../../src/services/widgets/WidgetTemplates";
import { makeWidgetTemplatesLive } from "../../../../src/services/widgets/WidgetTemplatesLive";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

const fixture = async () => {
  const home = await mkdtemp(join(tmpdir(), "cake-widget-templates-"));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const root = join(home, "widget-templates");
  const runtime = ManagedRuntime.make(makeWidgetTemplatesLive(root));
  cleanup.push(() => runtime.dispose());
  const templates = await runtime.runPromise(WidgetTemplates);
  const draft = (source: string, name = "board"): WidgetTemplateDraft => ({
    name,
    description: "A board: with notes",
    instructions: "Data: {notes: string[]}.",
    language: "html",
    source,
    sample: { notes: [] },
  });
  return { home, root, templates, draft, run: runtime.runPromise.bind(runtime) };
};

describe("WidgetTemplates", () => {
  it("lists nothing, and creates nothing, before the first template", async () => {
    const { home, templates, run } = await fixture();
    expect(await run(templates.list())).toEqual({ templates: [], removed: [] });
    expect(await run(templates.read("board"))).toBeUndefined();
    expect(await readdir(home)).toEqual([]);
  });

  it("uses a folder in the format of a skill, also one that was put there by hand", async () => {
    const { root, templates, run } = await fixture();
    const folder = join(root, "map");
    await mkdir(join(folder, "assets"), { recursive: true });
    await writeFile(join(folder, "SKILL.md"), "---\nname: map\ndescription: A map\n---\n\nDraw.\n");
    await writeFile(join(folder, "widget.json"), '{"language":"html","source":"assets/map.html"}');
    await writeFile(join(folder, "assets", "map.html"), "<p>Map</p>");
    await mkdir(join(root, "only-instructions"));
    await writeFile(
      join(root, "only-instructions", "SKILL.md"),
      "---\nname: only-instructions\ndescription: No template\n---\n",
    );
    expect((await run(templates.list())).templates).toEqual([
      { name: "map", description: "A map" },
    ]);
    expect(await run(templates.read("map"))).toEqual({
      name: "map",
      description: "A map",
      instructions: "Draw.",
      language: "html",
      source: "<p>Map</p>",
      folder,
      version: 1,
      previousVersions: [],
    });
  });

  it("keeps every replaced version, up to twenty, and brings one back with all its files", async () => {
    const { root, templates, draft, run } = await fixture();
    expect(await run(templates.save(draft("one")))).toEqual({ version: 1 });
    await writeFile(join(root, "board", "notes.md"), "Added by hand");
    expect(await run(templates.save(draft("two")))).toEqual({ version: 2, replacedVersion: 1 });
    expect(await run(templates.restore("board", 1))).toEqual({ restored: 1, replaced: 2 });
    expect(await run(templates.read("board"))).toMatchObject({
      ...draft("one"),
      version: 3,
      previousVersions: [2, 1],
    });
    expect(await readFile(join(root, "board", "notes.md"), "utf8")).toBe("Added by hand");
    await expect(run(templates.restore("board", 9))).rejects.toThrow("has no version 9");

    for (let index = 3; index <= 25; index++) await run(templates.save(draft(`${index}`)));
    const { previousVersions } = (await run(templates.read("board")))!;
    expect(previousVersions).toHaveLength(20);
    expect(previousVersions[0]).toBe(25);
    // Nothing half-written stays behind.
    expect((await readdir(root)).sort()).toEqual([".versions", "board"]);
  });

  it("brings back a removed template", async () => {
    const { templates, draft, run } = await fixture();
    await run(templates.save(draft("one")));
    expect(await run(templates.remove("board"))).toBe(1);
    expect(await run(templates.list())).toEqual({ templates: [], removed: ["board"] });
    await expect(run(templates.remove("board"))).rejects.toThrow("no widget template");
    expect(await run(templates.restore("board"))).toEqual({ restored: 1 });
    expect(await run(templates.read("board"))).toMatchObject({ source: "one" });
  });

  it("gives simultaneous saves a version each", async () => {
    const { templates, draft, run } = await fixture();
    await run(
      Effect.all(
        ["one", "two", "three"].map((source) => templates.save(draft(source))),
        { concurrency: "unbounded" },
      ),
    );
    expect(await run(templates.read("board"))).toMatchObject({ previousVersions: [2, 1] });
  });

  it("saves over the expected version only, also when saves compete", async () => {
    const { templates, draft, run } = await fixture();
    await expect(run(templates.save(draft("one"), 1))).rejects.toThrow("no current version");
    await run(templates.save(draft("one")));
    const results = await run(
      Effect.all(
        ["two", "three"].map((source) => Effect.result(templates.save(draft(source), 1))),
        { concurrency: "unbounded" },
      ),
    );
    expect(results.map(({ _tag }) => _tag)).toEqual(["Success", "Failure"]);
    expect(await run(templates.read("board"))).toMatchObject({
      source: "two",
      version: 2,
      previousVersions: [1],
    });
    // A removed template keeps its number, so the next one doesn't get it again.
    await run(templates.remove("board"));
    await expect(run(templates.save(draft("four"), 2))).rejects.toThrow("no current version");
    expect(await run(templates.save(draft("four")))).toEqual({ version: 3 });
  });

  it.each(["../outside", "..", ".versions", "a/b", "a\\b", "/tmp/a", "", "Board", "a".repeat(65)])(
    "refuses the name %j everywhere, and touches nothing",
    async (name) => {
      const { home, templates, draft, run } = await fixture();
      await mkdir(join(home, "outside"));
      await writeFile(join(home, "outside", "SKILL.md"), "Mine");
      await expect(run(templates.save(draft("one", name)))).rejects.toThrow();
      await expect(run(templates.remove(name))).rejects.toThrow();
      await expect(run(templates.restore(name))).rejects.toThrow();
      expect(await run(templates.read(name))).toBeUndefined();
      expect(await readdir(home)).toEqual(["outside"]);
      expect(await readFile(join(home, "outside", "SKILL.md"), "utf8")).toBe("Mine");
    },
  );

  it("follows no link out of a template's folder", async () => {
    const { home, root, templates, draft, run } = await fixture();
    await writeFile(join(home, "secret.json"), '"secret"');
    for (const [name, file] of [
      ["by-source", "widget.html"],
      ["by-sample", "sample.json"],
      ["by-manifest", "widget.json"],
      ["by-instructions", "SKILL.md"],
    ] as const) {
      await run(templates.save(draft("one", name)));
      const path = join(root, name, file);
      if (file === "SKILL.md") await writeFile(join(home, "secret.md"), await readFile(path));
      await rm(path);
      await symlink(join(home, file === "SKILL.md" ? "secret.md" : "secret.json"), path);
      await expect(run(templates.read(name))).rejects.toThrow(/must stay inside/);
    }
    expect((await run(templates.list())).templates.map(({ name }) => name)).not.toContain(
      "by-instructions",
    );
    const elsewhere = join(home, "elsewhere");
    await mkdir(elsewhere);
    await symlink(elsewhere, join(root, ".versions"));
    await expect(run(templates.save(draft("two", "by-source")))).rejects.toThrow(
      /must stay inside/,
    );
    expect(await readdir(elsewhere)).toEqual([]);
    expect(await readdir(root)).toContain("by-source");
  });
});
