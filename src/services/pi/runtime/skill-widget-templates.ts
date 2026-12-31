import { readFile, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { Result, Schema } from "effect";
import {
  WidgetTemplateMissing,
  type LoadWidgetTemplate,
  type ResolveWidgetTemplate,
  type WidgetTemplate,
} from "../../../contracts/widgets/widget-template";
import { inlineWidgetLanguageSchema } from "../../../contracts/widgets/inline-widget-contract";
import { maximumWidgetGuideCharacters, WidgetGuide } from "../../../contracts/widgets/widget-guide";
import type { WidgetBrowserOutput } from "../../../contracts/widgets/widget-browser-output";
import { canonicalPathIsInsideRoot } from "./workspace-paths";

const Manifest = Schema.Struct({
  source: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)),
  language: inlineWidgetLanguageSchema,
  guide: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096))),
  commands: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)),
  ),
});
const FsError = Schema.Struct({ code: Schema.String });

type WidgetTemplateFiles = Pick<WidgetTemplate, "language" | "source" | "guide" | "commands">;
interface TemplateSkill {
  readonly name: string;
  readonly baseDir: string;
}
type CompileTemplate = (
  language: WidgetTemplate["language"],
  source: string,
) => Promise<WidgetBrowserOutput>;

/** A file of the template, never one that a link outside its folder names. */
async function readTemplateFile(baseDir: string, file: string, what: string, limit: number) {
  const root = await realpath(baseDir);
  const path = await realpath(resolve(root, file));
  if (!canonicalPathIsInsideRoot(root, path))
    throw new Error(`${what} must stay inside its skill directory`);
  const metadata = await stat(path);
  if (!metadata.isFile() || metadata.size > limit)
    throw new Error(`${what} must be a file no larger than ${limit / 1024} KiB`);
  return readFile(path, "utf8");
}

/** The program, guide and commands that a folder's widget.json names, or undefined without that file. */
export async function readWidgetTemplateSource(
  baseDir: string,
): Promise<WidgetTemplateFiles | undefined> {
  let manifestText: string;
  try {
    manifestText = await readFile(resolve(baseDir, "widget.json"), "utf8");
  } catch (error) {
    const decoded = Schema.decodeUnknownOption(FsError)(error);
    if (decoded._tag === "Some" && decoded.value.code === "ENOENT") return undefined;
    throw error;
  }
  const manifest = Schema.decodeUnknownResult(Schema.fromJsonString(Manifest))(manifestText);
  if (Result.isFailure(manifest)) throw new Error(`Invalid widget.json: ${manifest.failure}`);
  const { language, source, guide, commands } = manifest.success;
  const files = {
    language,
    source: await readTemplateFile(baseDir, source, "Widget template source", 1_048_576),
    ...(commands === undefined
      ? null
      : {
          commands: await readTemplateFile(
            baseDir,
            commands,
            "Widget template commands",
            // In bytes, so generous. The commands are checked when they are used.
            524_288,
          ),
        }),
  };
  if (guide === undefined) return files;
  const text = (await readTemplateFile(baseDir, guide, "Widget template guide", 32_768)).trim();
  if (!Schema.is(WidgetGuide)(text))
    throw new Error(
      `Widget template guide ${guide} must have 1 to ${maximumWidgetGuideCharacters} characters`,
    );
  return { ...files, guide: text };
}

const notLoaded = (skill: string) =>
  new WidgetTemplateMissing(
    `Widget template skill ${JSON.stringify(skill)} is not loaded in this session.`,
  );
const withoutManifest = (skill: string) =>
  new WidgetTemplateMissing(`Skill ${JSON.stringify(skill)} does not supply widget.json.`);

/** Prepare opted-in skill renderers at session startup, not on the document request path.
 * Uses the existing compiler/package environment; never installs dependencies or changes settings.
 * The resulting map is a session resource snapshot, not another artifact or mutable document.
 */
export async function prepareSkillWidgetTemplates(
  skills: ReadonlyArray<TemplateSkill>,
  compile: CompileTemplate | undefined,
): Promise<ResolveWidgetTemplate> {
  const prepared = await Promise.allSettled(
    skills.map(async (skill) => {
      const program = await readWidgetTemplateSource(skill.baseDir);
      if (!program) return undefined;
      if (!compile) throw new Error("Widget template preparation is unavailable in this session");
      return { ...program, browser: await compile(program.language, program.source) };
    }),
  );
  const entries = new Map<string, (typeof prepared)[number]>();
  prepared.forEach((entry, index) => {
    const skill = skills[index];
    if (skill) entries.set(skill.name, entry);
  });
  return (skill) => {
    const entry = entries.get(skill);
    if (!entry) throw notLoaded(skill);
    if (entry.status === "rejected")
      throw new Error(
        `Widget template ${JSON.stringify(skill)} could not be prepared: ${String(entry.reason)}`,
      );
    if (!entry.value) throw withoutManifest(skill);
    return entry.value;
  };
}

/**
 * Prepares a skill's template when it is first used, so opening a session costs nothing extra.
 * `startup` has the templates that the session prepared before it opened, if it did.
 */
export function loadSkillWidgetTemplates(
  skills: () => ReadonlyArray<TemplateSkill> | Promise<ReadonlyArray<TemplateSkill>>,
  compile: CompileTemplate | undefined,
  startup?: ResolveWidgetTemplate,
): LoadWidgetTemplate {
  const prepared = new Map<string, Promise<WidgetTemplate>>();
  const find = async (name: string) =>
    (await skills()).find((candidate) => candidate.name === name);
  const prepare = async (name: string) => {
    const skill = await find(name);
    return (await prepareSkillWidgetTemplates(skill ? [skill] : [], compile))(name);
  };
  const load: LoadWidgetTemplate = async (name, options) => {
    if (options?.current) {
      const template = await prepare(name);
      prepared.set(name, Promise.resolve(template));
      return template;
    }
    const existing = prepared.get(name);
    if (existing) return existing;
    if (startup) return startup(name);
    const template = prepare(name);
    prepared.set(name, template);
    template.catch(() => prepared.delete(name));
    return template;
  };
  return Object.assign(load, {
    async source(name: string) {
      const skill = await find(name);
      if (!skill) throw notLoaded(name);
      const program = await readWidgetTemplateSource(skill.baseDir);
      if (!program) throw withoutManifest(name);
      return { ...program, folder: skill.baseDir };
    },
  });
}
