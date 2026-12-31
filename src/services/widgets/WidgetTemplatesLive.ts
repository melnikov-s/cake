import { existsSync, realpathSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Effect, Layer, Schema, Semaphore } from "effect";
import { jsonValueSchema } from "../../contracts/serialization/json-contract";
import {
  assertWidgetTemplateVersion,
  WidgetTemplateName,
} from "../../contracts/widgets/widget-template-library";
import { skillIndex } from "../agent/runtime/agent-resources";
import { skillInstructions } from "../agent/runtime/skill-file";
import { readWidgetTemplateSource } from "../pi/runtime/skill-widget-templates";
import { canonicalPathIsInsideRoot } from "../pi/runtime/workspace-paths";
import { WidgetTemplates, WidgetTemplatesError } from "./WidgetTemplates";

const keptVersions = 20;
const instructionsFile = "SKILL.md";
const manifestFile = "widget.json";
const sampleFile = "sample.json";
const guideFile = "guide.md";
const commandsFile = "commands.js";
const sourceFile = { html: "widget.html", react: "widget.tsx" } as const;

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";
const absent = (error: unknown) => {
  if (isMissing(error)) return undefined;
  throw error;
};

/**
 * One folder per template, in the format of a skill with a widget template. `.versions/<name>/<n>`
 * has what was replaced or removed. Hidden folders are never templates.
 */
export const makeWidgetTemplatesLive = (directory: string) =>
  Layer.effect(
    WidgetTemplates,
    Effect.gen(function* () {
      const root = resolve(directory);
      const versionsRoot = join(root, ".versions");
      const lock = yield* Semaphore.make(1);
      /** One at a time, so that nobody reads a folder while it is being replaced. */
      const exclusively = <A>(work: () => Promise<A>) =>
        lock.withPermits(1)(
          Effect.uninterruptible(
            Effect.tryPromise({
              try: work,
              catch: (cause) =>
                new WidgetTemplatesError({
                  message: cause instanceof Error ? cause.message : String(cause),
                }),
            }),
          ),
        );
      const folderOf = (name: string) =>
        join(root, Schema.decodeUnknownSync(WidgetTemplateName)(name));
      const versionsOf = async (name: string) =>
        ((await readdir(join(versionsRoot, name)).catch(absent)) ?? [])
          .filter((entry) => /^[1-9]\d*$/.test(entry))
          .map(Number)
          .sort((left, right) => right - left);
      /** The current version has the number under which it will be kept. */
      const currentVersion = async (name: string) =>
        existsSync(folderOf(name)) ? ((await versionsOf(name))[0] ?? 0) + 1 : undefined;
      const versionFolder = (name: string, version: number) =>
        join(versionsRoot, name, String(version));

      /** Never follows a link out of the template's folder. */
      const readOwnFile = async (folder: string, file: string) => {
        const text = await readFile(join(folder, file), "utf8").catch(absent);
        if (
          text !== undefined &&
          !canonicalPathIsInsideRoot(await realpath(folder), join(folder, file))
        )
          throw new Error(`${file} must stay inside the template's folder ${folder}`);
        return text;
      };

      /** Moves the current version, if any, to the previous ones. */
      const retire = async (name: string) => {
        if (!existsSync(folderOf(name))) return undefined;
        for (const kept of [versionsRoot, join(versionsRoot, name)]) {
          await mkdir(kept, { recursive: true, mode: 0o700 });
          if (!canonicalPathIsInsideRoot(await realpath(root), kept))
            throw new Error(`${kept} must stay inside ${root}`);
        }
        const previous = await versionsOf(name);
        const version = (previous[0] ?? 0) + 1;
        await rename(folderOf(name), versionFolder(name, version));
        for (const old of previous.slice(keptVersions - 1))
          await rm(versionFolder(name, old), { recursive: true, force: true });
        return version;
      };

      /** Writes the new version beside the current one, and only then changes places. */
      const replace = async (name: string, write: (folder: string) => Promise<void>) => {
        const folder = folderOf(name);
        await mkdir(root, { recursive: true, mode: 0o700 });
        const staged = await mkdtemp(join(root, ".new-"));
        try {
          await write(staged);
          const replaced = await retire(name);
          try {
            await rename(staged, folder);
          } catch (error) {
            if (replaced !== undefined) await rename(versionFolder(name, replaced), folder);
            throw error;
          }
          return replaced;
        } finally {
          await rm(staged, { recursive: true, force: true });
        }
      };

      return WidgetTemplates.of({
        list: Effect.fn("WidgetTemplates.list")(() =>
          exclusively(async () => {
            const templates = (await skillIndex(root, false))
              .filter(({ path }) => {
                const folder = dirname(path);
                return (
                  existsSync(join(folder, manifestFile)) &&
                  canonicalPathIsInsideRoot(realpathSync(folder), path)
                );
              })
              .map(({ name, description }) => ({ name, description }))
              .sort((left, right) => left.name.localeCompare(right.name));
            const removed = [];
            for (const name of (await readdir(versionsRoot).catch(absent)) ?? [])
              if (
                Schema.is(WidgetTemplateName)(name) &&
                !existsSync(folderOf(name)) &&
                (await versionsOf(name)).length
              )
                removed.push(name);
            return { templates, removed: removed.sort() };
          }),
        ),
        // A name that no template can have is only unknown here: sessions also look up skills.
        read: Effect.fn("WidgetTemplates.read")((name) =>
          exclusively(async () => {
            const found = (await skillIndex(root, false)).find((skill) => skill.name === name);
            if (!found) return undefined;
            const folder = dirname(found.path);
            const text = await readOwnFile(folder, instructionsFile);
            if (text === undefined || (await readOwnFile(folder, manifestFile)) === undefined)
              return undefined;
            const program = await readWidgetTemplateSource(folder);
            if (!program) return undefined;
            const sample = await readOwnFile(folder, sampleFile);
            return {
              name,
              description: found.description,
              instructions: skillInstructions(text),
              ...program,
              ...(sample === undefined
                ? null
                : {
                    sample: Schema.decodeUnknownSync(Schema.fromJsonString(jsonValueSchema))(
                      sample,
                    ),
                  }),
              folder,
              version: (await currentVersion(name))!,
              previousVersions: await versionsOf(name),
            };
          }),
        ),
        save: Effect.fn("WidgetTemplates.save")(
          (
            { name, description, instructions, language, source, guide, commands, sample },
            expectedVersion,
          ) =>
            exclusively(async () => {
              if (expectedVersion !== undefined)
                assertWidgetTemplateVersion(name, await currentVersion(name), expectedVersion);
              const replacedVersion = await replace(name, async (folder) => {
                const files = {
                  [instructionsFile]: `---\nname: ${name}\ndescription: ${description}\n---\n\n${instructions.trim()}\n`,
                  [manifestFile]: `${JSON.stringify({ language, source: sourceFile[language], ...(guide === undefined ? null : { guide: guideFile }), ...(commands === undefined ? null : { commands: commandsFile }) }, null, 2)}\n`,
                  [sourceFile[language]]: source,
                  [sampleFile]: `${JSON.stringify(sample, null, 2)}\n`,
                  ...(guide === undefined ? null : { [guideFile]: `${guide.trim()}\n` }),
                  ...(commands === undefined ? null : { [commandsFile]: commands }),
                };
                for (const [file, text] of Object.entries(files))
                  await writeFile(join(folder, file), text, { mode: 0o600 });
              });
              return {
                version: (await currentVersion(name))!,
                ...(replacedVersion === undefined ? null : { replacedVersion }),
              };
            }),
        ),
        restore: Effect.fn("WidgetTemplates.restore")((name, version) =>
          exclusively(async () => {
            folderOf(name);
            const versions = await versionsOf(name);
            const restored = version ?? versions[0];
            if (restored === undefined || !versions.includes(restored))
              throw new Error(
                versions.length
                  ? `Widget template ${JSON.stringify(name)} has no version ${restored}. It has ${versions.join(", ")}.`
                  : `Widget template ${JSON.stringify(name)} has no previous versions.`,
              );
            const replaced = await replace(name, (folder) =>
              cp(versionFolder(name, restored), folder, { recursive: true }),
            );
            return { restored, ...(replaced === undefined ? null : { replaced }) };
          }),
        ),
        remove: Effect.fn("WidgetTemplates.remove")((name) =>
          exclusively(async () => {
            const version = await retire(name);
            if (version === undefined)
              throw new Error(`Cake has no widget template ${JSON.stringify(name)}.`);
            return version;
          }),
        ),
      });
    }),
  );
