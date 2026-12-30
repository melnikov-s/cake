import { Schema } from "effect";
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
  WidgetTemplateName,
  type WidgetTemplateLibrary,
} from "../../contracts/widgets/widget-template-library";
import { widgetFilesFromSource } from "../../services/widgets/widget-files";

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
const saveInput = Schema.Struct({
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
          const { language, source, folder } = template;
          return { language, source, folder, library: true };
        },
      ),
  });
};

export function createWidgetTemplateOperations({
  templateLibrary: library,
  resolveWidgetTemplate: skills,
  renderAuthoredWidget: render,
}: Pick<
  CakeArtifactOperationOptions,
  "templateLibrary" | "resolveWidgetTemplate" | "renderAuthoredWidget"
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
        "To change a template, read it with source:true and save the whole of it with widgets.templates.save.",
      ],
      examples: [
        { input: { name: "editable-board" } },
        { input: { name: "editable-board", source: true } },
      ],
      result:
        "The instructions, a complete example call, the folder and the numbers of previous versions; with source:true also the program. A notice says when a skill's template with that name comes first in this session.",
      async execute(input) {
        const { name, source } = Schema.decodeUnknownSync(readInput)(input);
        const template = await library.read(name);
        if (!template)
          throw new Error(
            `Cake has no widget template ${JSON.stringify(name)}. widgets.templates.list shows its templates.`,
          );
        const { description, instructions, sample } = template;
        return {
          name,
          description,
          instructions,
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
          previousVersions: [...template.previousVersions],
          ...(source ? { language: template.language, source: template.source } : null),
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
      summary: "Save a widget template for every project and chat",
      inputSchema: saveInput,
      guidance: [
        "For a widget that will be needed again with other data. source is one complete HTML document or React module, as in widgets.present. It must read all of its data from saved state: a template with fixed content is of no use to others.",
        "Name and describe it for agents that don't know this conversation or project. instructions need the purpose, the data format and its limits. Cake adds the example call from sample.",
        "Cake compiles source and renders it with sample first. If that fails, nothing is saved. Check the returned picture.",
        "An existing template with that name is replaced as a whole, for every project and chat, and becomes a previous version: see widgets.templates.restore. Read it before you replace it. Existing widgets change only with widgets.update-from-template.",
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
      ],
      result:
        "The folder, a PNG of the sample and, if a template was replaced, the number of its previous version. The template can be used at once.",
      limitations: [
        "Needs a connected Cake desktop window for the picture.",
        `Sample data can have up to ${maximumSampleBytes / 1024} KiB. A template can use only installed widget libraries.`,
      ],
      async execute(input, { signal, runtime }) {
        const draft = Schema.decodeUnknownSync(saveInput)(input);
        if (!runtime.sessionId) throw new Error("The Cake session is not ready");
        if (Buffer.byteLength(JSON.stringify(draft.sample)) > maximumSampleBytes)
          throw new Error(`Sample data can have up to ${maximumSampleBytes / 1024} KiB.`);
        const { source, preview, diagnostics } = await render({
          sessionId: runtime.sessionId,
          language: draft.language,
          files: widgetFilesFromSource(draft.source, draft.language),
          initialState: draft.sample,
          signal,
        });
        signal.throwIfAborted();
        const replacedVersion = await library.save({ ...draft, source });
        return cakeOperationImageResult(
          {
            name: draft.name,
            saved: true,
            ...(replacedVersion === undefined ? null : { replacedVersion }),
            diagnostics: [...diagnostics],
            ...(await skillFirst(draft.name)),
          },
          [{ type: "image", ...preview }],
        );
      },
    });
  return operations;
}
