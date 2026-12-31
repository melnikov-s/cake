import { createHash } from "node:crypto";
import { Schema, Struct } from "effect";
import { AgentListInput, agentListPage } from "../../contracts/agent/agent-list-data";
import {
  cakeOperationImageResult,
  type CakeOperationDefinition,
} from "../../contracts/agent/cake-operation";
import type { CakeArtifactOperationOptions } from "../../contracts/artifacts/artifact-agent-control";
import { jsonValueSchema } from "../../contracts/serialization/json-contract";
import {
  inlineWidgetLanguageSchema,
  inlineWidgetSourceSchema,
} from "../../contracts/widgets/inline-widget-contract";
import {
  WidgetTemplateMissing,
  type LoadWidgetTemplate,
  type WidgetTemplateSource,
} from "../../contracts/widgets/widget-template";
import {
  assertWidgetTemplateVersion,
  WidgetTemplateName,
  type WidgetTemplateLibrary,
} from "../../contracts/widgets/widget-template-library";
import { WidgetCommandsSource } from "../../contracts/widgets/widget-commands";
import { WidgetGuide } from "../../contracts/widgets/widget-guide";
import { editText } from "../../services/pi/edit-text";
import { widgetFilesFromSource } from "../../services/widgets/widget-files";
import { prepareGuide } from "./widgetGuides";

/** What to do before writing a widget. */
export const checkTemplatesFirst =
  "First call widgets.templates.list. If a template fits, use it with widgets.instantiate instead of writing the widget from scratch.";

const maximumSampleBytes = 65_536;
const nameInput = Schema.Struct({ name: WidgetTemplateName });
const readInput = Schema.Struct({
  name: WidgetTemplateName,
  source: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Also return the program, to change it." }),
  ),
});
const restoreInput = Schema.Struct({
  name: WidgetTemplateName,
  version: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
});
const draftSchema = Schema.Struct({
  name: WidgetTemplateName,
  description: Schema.String.check(
    Schema.isMaxLength(256),
    Schema.isPattern(/^\S(?:.*\S)?$/),
  ).annotate({ description: "One line: what the template is for." }),
  instructions: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(65_536)).annotate({
    description: "Markdown for the agent that uses it: purpose and data format.",
  }),
  language: inlineWidgetLanguageSchema,
  source: inlineWidgetSourceSchema,
  sample: jsonValueSchema.annotate({
    description: "Example of initialState. Cake renders the check and the example call with it.",
  }),
  guide: Schema.optionalKey(WidgetGuide),
  commands: Schema.optionalKey(WidgetCommandsSource),
});
const { name: _name, guide: _guide, commands: _commands, ...draftContent } = draftSchema.fields;
const pathField = {
  path: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)).annotate({
      description: "Workspace-relative file with the program, instead of source.",
    }),
  ),
  commandsPath: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)).annotate({
      description: "Workspace-relative file with the commands, instead of commands.",
    }),
  ),
};
const newInput = Schema.Struct({
  ...draftSchema.fields,
  source: Schema.optionalKey(inlineWidgetSourceSchema),
  ...pathField,
});
const changeInput = Schema.Struct({
  name: WidgetTemplateName,
  expectedVersion: Schema.Int.check(Schema.isGreaterThan(0)).annotate({
    description: "The version you read or saved last. The save fails if it isn't current.",
  }),
  ...Struct.map(draftContent, Schema.optionalKey),
  guide: Schema.optionalKey(
    Schema.NullOr(WidgetGuide).annotate({ description: "null removes the guide." }),
  ),
  commands: Schema.optionalKey(
    Schema.NullOr(WidgetCommandsSource).annotate({ description: "null removes the commands." }),
  ),
  ...pathField,
  edits: Schema.optionalKey(
    Schema.NonEmptyArray(
      Schema.Struct({
        oldText: Schema.String.check(Schema.isMinLength(1)),
        newText: Schema.String,
      }),
    ).annotate({ description: "Changes to the current program, instead of source." }),
  ),
});
const saveInput = Schema.Union([newInput, changeInput]);
const saveInputWithoutFiles = Schema.Union([
  newInput.mapFields(Struct.omit(["path", "commandsPath"])),
  changeInput.mapFields(Struct.omit(["path", "commandsPath"])),
]);

/** Identifies the exact bytes of the saved program, as `wc -c` and `shasum -a 256` do. */
const sourceIdentity = (source: string) => ({
  sourceBytes: Buffer.byteLength(source),
  sourceSha256: createHash("sha256").update(source).digest("hex"),
});

/** A skill's template that can't be prepared fails; it is not replaced by Cake's. */
async function skillsFirst<Template>(
  name: string,
  fromSkill: (() => Template | Promise<Template>) | undefined,
  fromLibrary: () => Promise<Template | undefined>,
): Promise<Template> {
  let missing = `Widget template ${JSON.stringify(name)} is not a skill in this session.`;
  try {
    if (fromSkill) return await fromSkill();
  } catch (error) {
    if (!(error instanceof WidgetTemplateMissing)) throw error;
    missing = error.message;
  }
  const template = await fromLibrary().catch((error) => {
    throw new Error(
      `Cake's widget template ${JSON.stringify(name)} could not be prepared: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  if (template) return template;
  throw new WidgetTemplateMissing(
    `${missing} Cake has no template with that name either: see widgets.templates.list.`,
  );
}

/**
 * The only way in which commands find a template: first the skills that the session can use, then
 * Cake's own. `source` finds the same one.
 */
export const findWidgetTemplate = (
  skills: LoadWidgetTemplate | undefined,
  library: WidgetTemplateLibrary | undefined,
): LoadWidgetTemplate | undefined => {
  if (!library) return skills;
  const load: LoadWidgetTemplate = (name, options) =>
    skillsFirst(name, skills && (() => skills(name, options)), () => library.load(name));
  const skillSource = skills?.source;
  // Without a way to look at the skills, Cake's own template could be the wrong one.
  if (skills && !skillSource) return load;
  return Object.assign(load, {
    source: (name: string) =>
      skillsFirst<WidgetTemplateSource>(
        name,
        skillSource && (() => skillSource(name)),
        async () => {
          const template = await library.read(name);
          if (!template) return undefined;
          const { language, source, guide, commands, folder } = template;
          return {
            language,
            source,
            folder,
            library: true,
            ...(guide === undefined ? null : { guide }),
            ...(commands === undefined ? null : { commands }),
          };
        },
      ),
  });
};

export function createWidgetTemplateOperations({
  templateLibrary: library,
  resolveWidgetTemplate: skills,
  renderAuthoredWidget: render,
  importArtifactFile: importFile,
}: Pick<
  CakeArtifactOperationOptions,
  "templateLibrary" | "resolveWidgetTemplate" | "renderAuthoredWidget" | "importArtifactFile"
>): CakeOperationDefinition[] {
  if (!library) return [];
  /** Says so when the caller would get a skill's template instead of the one it asks about. */
  const skillFirst = async (name: string) => {
    try {
      if (!skills) return null;
      await skills(name);
    } catch (error) {
      if (error instanceof WidgetTemplateMissing) return null;
    }
    return {
      notice: `This session has a skill with a widget template named ${JSON.stringify(name)}. Here, that name means the skill's template, not this one.`,
    };
  };
  const readTemplate = async (name: string) => {
    const template = await library.read(name);
    if (template) return template;
    throw new Error(
      `Cake has no widget template ${JSON.stringify(name)}. widgets.templates.list shows its templates.`,
    );
  };
  /** The same access as artifacts.create with a file: a session without that can't name a path. */
  const readProgram = async (name: string, path: string) => {
    if (!importFile) throw new Error("This chat can't read a file for a template. Send source.");
    const file = await importFile({ id: name, path, revision: 1 });
    if (file.kind !== "file") throw new Error(`${path} is not a file`);
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        Buffer.from(file.payload.data, "base64"),
      );
    } catch {
      throw new Error(`${path} is not UTF-8 text`);
    }
  };
  const operations: CakeOperationDefinition[] = [
    {
      command: "widgets.templates.list",
      topic: "widgets",
      summary: "List Cake's widget templates; check before writing a widget",
      inputSchema: AgentListInput,
      guidance: [
        "Cake's own templates work in every project and chat, without a skill. Skills can bring more; those are in your list of skills.",
        "If one fits, widgets.templates.read has its data format and an example call.",
      ],
      examples: [{ input: {} }, { input: { query: "board" } }],
      result:
        "One page of names with one line about each. removed has names that widgets.templates.restore can bring back.",
      async execute(input) {
        const request = Schema.decodeUnknownSync(AgentListInput)(input);
        const { templates, removed } = await library.list();
        const query = request.query?.toLowerCase();
        const { items, ...page } = agentListPage(
          templates.filter(
            ({ name, description }) =>
              !query || `${name}\n${description}`.toLowerCase().includes(query),
          ),
          request,
        );
        return {
          ...page,
          templates: items.map((template) => ({ ...template })),
          ...(removed.length ? { removed: [...removed] } : null),
        };
      },
    },
    {
      command: "widgets.templates.read",
      topic: "widgets",
      summary: "Read how to use a widget template",
      inputSchema: readInput,
      guidance: [
        "Then create the widget with the example call: use your own id, title, data and fallback. You don't need the source for that.",
        "To change a template, send its version and only the changes to widgets.templates.save. source:true returns the program, to find the text to replace.",
      ],
      examples: [
        { input: { name: "editable-board" } },
        { input: { name: "editable-board", source: true } },
      ],
      result:
        "The instructions, the guide that its widgets carry, a complete example call, the folder, the current version, the numbers of previous versions, and the size and SHA-256 of the program; with source:true also the program and the source of its commands (hasCommands). A notice says when a skill's template with that name comes first in this session.",
      async execute(input) {
        const { name, source } = Schema.decodeUnknownSync(readInput)(input);
        const template = await readTemplate(name);
        const { description, instructions, sample, guide, commands } = template;
        return {
          name,
          description,
          instructions,
          ...(guide === undefined ? null : { guide }),
          ...(commands === undefined ? null : { hasCommands: true }),
          ...(sample === undefined
            ? null
            : {
                example: {
                  command: "widgets.instantiate",
                  input: {
                    id: `my-${name}`,
                    title: "Title for the user",
                    template: name,
                    initialState: sample,
                    fallback: { markdown: "The same content as text." },
                  },
                },
              }),
          folder: template.folder,
          version: template.version,
          previousVersions: [...template.previousVersions],
          ...sourceIdentity(template.source),
          ...(source
            ? {
                language: template.language,
                source: template.source,
                ...(commands === undefined ? null : { commands }),
              }
            : null),
          ...(await skillFirst(name)),
        };
      },
    },
    {
      command: "widgets.templates.restore",
      topic: "widgets",
      summary: "Bring back a previous or removed widget template",
      inputSchema: restoreInput,
      guidance: [
        "Without version it takes the newest previous one. What it replaces becomes a previous version, so a second call undoes the first.",
      ],
      examples: [
        { input: { name: "editable-board" } },
        { input: { name: "editable-board", version: 2 } },
      ],
      result:
        "The version that is current again, and the number of the version it replaced, if any.",
      async execute(input) {
        const { name, version } = Schema.decodeUnknownSync(restoreInput)(input);
        return { name, ...(await library.restore(name, version)) };
      },
    },
    {
      command: "widgets.templates.remove",
      topic: "widgets",
      summary: "Remove a widget template",
      inputSchema: nameInput,
      guidance: [
        "Every project and chat loses it. Widgets made from it keep their program and data; only widgets.update-from-template stops working for them.",
      ],
      examples: [{ input: { name: "editable-board" } }],
      result: "The version number with which widgets.templates.restore brings it back.",
      async execute(input) {
        const { name } = Schema.decodeUnknownSync(nameInput)(input);
        return { name, removed: true, keptAsVersion: await library.remove(name) };
      },
    },
  ];
  if (render)
    operations.push({
      command: "widgets.templates.save",
      topic: "widgets",
      summary: "Save or change a widget template for every project and chat",
      inputSchema: importFile ? saveInput : saveInputWithoutFiles,
      guidance: [
        "For a widget that will be needed again with other data. source is one complete HTML document or React module, as in widgets.present. It must read all of its data from saved state: a template with fixed content is of no use to others.",
        "Name and describe it for agents that don't know this conversation or project. instructions are for making a new widget: the purpose, the data format and its limits. Cake adds the example call from sample.",
        "guide is for working with a widget that exists: what its data means, the best way to read and change it, what to avoid. Every widget made from the template carries it, and Cake gives it to each agent that starts to use one, in any project. Keep it short. Without it agents only see the data.",
        "commands are functions with which agents read and change the widget's saved data in one short call, also while it is not open. Widgets carry them like the guide. Cake runs the source once to read what it declares; a mistake there saves nothing.",
        "Cake compiles source and renders it with sample first. If that fails, nothing is saved. Check the returned picture.",
        "To change a template, send expectedVersion and only what changes; the rest stays. Each oldText in edits must occur exactly once in the current program, character for character, and edits must not overlap. An empty newText deletes. If someone saved another version in between, nothing is saved: read it again.",
        ...(importFile
          ? [
              "path takes the program and commandsPath the commands from a file in this session's workspace, so that you don't send them as text. Not outside the workspace, also not through a link.",
            ]
          : []),
        "Without expectedVersion, an existing template with that name is replaced as a whole. Either way the old one becomes a previous version for every project and chat: see widgets.templates.restore. Existing widgets change only with widgets.update-from-template.",
      ],
      examples: [
        {
          input: {
            name: "tap-counter",
            description: "A counter that keeps its value",
            instructions: "Counts taps. Data: {count: number}, zero or more.",
            language: "html",
            source:
              "<!doctype html><html><body><button>0</button><script>const b=document.querySelector('button');cakeArtifact.subscribe(()=>{const s=cakeArtifact.getSnapshot();if(s.hydrated)b.textContent=s.value.count});b.onclick=()=>{const s=cakeArtifact.getSnapshot();return cakeArtifact.replace({count:s.value.count+1},s.version)};</script></body></html>",
            sample: { count: 3 },
          },
        },
        {
          input: {
            name: "tap-counter",
            expectedVersion: 1,
            edits: [{ oldText: "s.value.count+1", newText: "s.value.count+2" }],
          },
        },
        ...(importFile
          ? [{ input: { name: "tap-counter", expectedVersion: 2, path: "widgets/counter.html" } }]
          : []),
      ],
      result:
        "The saved version for the next expectedVersion, the number of the version it replaced, if any, and a PNG of the sample. sourceBytes and sourceSha256 are of the saved program, which is what you sent, byte for byte. Only a five-option prototype can differ: then reformatted is true. The template can be used at once.",
      limitations: [
        "Needs a connected Cake desktop window for the picture.",
        `Sample data can have up to ${maximumSampleBytes / 1024} KiB. A template can use only installed widget libraries.`,
      ],
      async execute(input, { signal, runtime, toolCallId }) {
        const request = Schema.decodeUnknownSync(saveInput)(input);
        if (!runtime.sessionId) throw new Error("The Cake session is not ready");
        const { name, source, path } = request;
        const change = "expectedVersion" in request ? request : undefined;
        const edits = change?.edits;
        const programs = [source, path, edits].filter((program) => program !== undefined).length;
        if (programs > 1) throw new Error("Send only one of source, path and edits.");
        if (!change && programs === 0) throw new Error("Send the program in source or path.");
        if (change && Object.keys(change).length === 2)
          throw new Error("Send what changes, not only name and expectedVersion.");

        const current = change && (await readTemplate(name));
        if (change) assertWidgetTemplateVersion(name, current?.version, change.expectedVersion);
        let program = source ?? current?.source;
        if (path !== undefined) program = await readProgram(name, path);
        if (current && edits) {
          // Otherwise Pi also accepts similar text, and then rewrites quotes and dashes near it.
          const missing = edits.findIndex(({ oldText }) => !current.source.includes(oldText));
          if (missing !== -1)
            throw new Error(
              `edits[${missing}].oldText is not in the program of ${JSON.stringify(name)}. It must match exactly. Nothing was saved.`,
            );
          program = await editText({
            workingDirectory: current.folder,
            path: name,
            text: current.source,
            edits,
            toolCallId,
            signal,
          });
        }
        if (request.commands != null && request.commandsPath !== undefined)
          throw new Error("Send only one of commands and commandsPath.");
        // What the request leaves out stays as it is. Fields that no draft has are dropped.
        const guide = request.guide === undefined ? current?.guide : request.guide;
        const sentCommands =
          request.commandsPath === undefined
            ? request.commands
            : await readProgram(name, request.commandsPath);
        const commands = sentCommands === undefined ? current?.commands : sentCommands;
        const { guide: _guide, commands: _commands, ...kept } = { ...current, ...request };
        const draft = Schema.decodeUnknownSync(draftSchema)({
          ...kept,
          source: program,
          ...(guide == null ? null : { guide }),
          ...(commands == null ? null : { commands }),
        });
        if (draft.commands !== undefined) await prepareGuide({ commands: draft.commands }, signal);
        if (Buffer.byteLength(JSON.stringify(draft.sample)) > maximumSampleBytes)
          throw new Error(`Sample data can have up to ${maximumSampleBytes / 1024} KiB.`);
        const rendered = await render({
          sessionId: runtime.sessionId,
          language: draft.language,
          files: widgetFilesFromSource(draft.source, draft.language),
          initialState: draft.sample,
          signal,
        });
        signal.throwIfAborted();
        // Rendering trims the program. Keep the white space, so that a saved file has the same hash.
        const reformatted = rendered.source !== draft.source.trim();
        const saved = reformatted ? rendered.source : draft.source;
        const versions = await library.save({ ...draft, source: saved }, change?.expectedVersion);
        return cakeOperationImageResult(
          {
            name,
            saved: true,
            ...versions,
            ...sourceIdentity(saved),
            ...(reformatted ? { reformatted } : null),
            diagnostics: [...rendered.diagnostics],
            ...(await skillFirst(name)),
          },
          [{ type: "image", ...rendered.preview }],
        );
      },
    });
  return operations;
}
