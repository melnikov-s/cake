import { createHash } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";
import {
  WidgetTemplateMissing,
  WidgetTemplateOrigin,
  withoutTemplate,
  type WidgetTemplate,
  type WidgetTemplateCheck,
} from "../../contracts/widgets/widget-template";
import type { CakeArtifactOperationOptions } from "../../contracts/artifacts/artifact-agent-control";
import type {
  CakeCardOrigin,
  CakeOperationHost,
  CakeOperationRuntime,
} from "../../contracts/agent/cake-operation-context";
import { toJsonValue } from "../../utils/to-json-value";
import { editText } from "../../services/pi/edit-text";
import { createCakeArtifactStateOperations } from "./cake-artifact-state-operations";
import { createSelectedDesignOperations } from "./cake-selected-design-operations";
import { readPrototypeSource } from "../../services/widgets/prototype-source";
import { Schema } from "effect";
import { WidgetGuide } from "../../contracts/widgets/widget-guide";
import { WidgetCommandsSource } from "../../contracts/widgets/widget-commands";
import { WidgetCaptureViewport } from "../../contracts/widgets/widget-capture-viewport";
import { inlineWidgetLanguageSchema } from "../../contracts/widgets/inline-widget-contract";
import { retainedWidgetPreviewEvidence } from "../../contracts/widgets/widget-view-evidence";
import { jsonValueSchema } from "../../contracts/serialization/json-contract";
import {
  AgentListInput,
  agentListLabel,
  agentListPage,
} from "../../contracts/agent/agent-list-data";

import {
  MAX_ARTIFACT_INPUT_BYTES,
  htmlArtifactHeightSchema,
  artifactPointerSchema,
  parseArtifactInput,
  type ArtifactRecord,
  type CakeArtifactV1,
} from "../../contracts/artifacts/artifact-contract";

import {
  checkTemplatesFirst,
  createWidgetTemplateOperations,
  findWidgetTemplate,
} from "../widgets/cake-widget-template-operations";
import {
  authoredWidgetGuidance,
  createAuthoredWidgets,
  widgetSourceVariants,
} from "../widgets/authoredWidgets";
import {
  hasGuideOf,
  prepareGuide,
  withGuide,
  type WidgetGuideChange,
} from "../widgets/widgetGuides";
import { widgetConversationFromOperation } from "../widgets/widgetOperationContext";
import { widgetProgressReporter } from "../widgets/widgetProgress";
import {
  ChosenModelHtmlResult,
  chosenModelGuidance,
  createChosenModelBuilds,
} from "../widgets/chosenModelBuilds";
import { CakeModelSelection } from "../../contracts/model-presets/cake-model-selection";
import { ArtifactProjectionMetadata } from "../../contracts/artifacts/artifact-projection-data";
import {
  cakeOperationImageResult,
  type CakeOperationDefinition,
  type CakeOperationExecutionContext,
} from "../../contracts/agent/cake-operation";

type ArtifactFileImportInput = Parameters<
  NonNullable<CakeArtifactOperationOptions["importArtifactFile"]>
>[0];

const artifactIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/),
);
const titleSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512));
const descriptionSchema = Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4096)));
const markdownSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_ARTIFACT_INPUT_BYTES),
);

const widgetFields = {
  description: descriptionSchema,
  language: Schema.optionalKey(inlineWidgetLanguageSchema),
  id: artifactIdSchema,
  title: titleSchema,
  brief: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(262_144)),
  initialState: Schema.optionalKey(jsonValueSchema),
  guide: Schema.optionalKey(WidgetGuide),
  commands: Schema.optionalKey(WidgetCommandsSource),
  fallback: Schema.Struct({ markdown: markdownSchema }),
};
const widgetSchema = Schema.Struct({ ...widgetFields, data: Schema.optionalKey(Schema.Unknown) });

const htmlFields = {
  description: descriptionSchema,
  id: artifactIdSchema,
  title: titleSchema,
  height: Schema.optionalKey(htmlArtifactHeightSchema),
};
const htmlPresentSchema = Schema.Struct({ ...htmlFields, html: markdownSchema });
/** Another model writes it, so the caller sends what to say instead of the source. */
const chosenModelField = {
  model: CakeModelSelection.annotate({
    description: "Another model builds it: a preset name, or a model as in sessions.create.",
  }),
};
const briefFields = {
  brief: widgetFields.brief,
  data: Schema.optionalKey(jsonValueSchema),
};
const htmlBriefSchema = Schema.Struct({ ...htmlFields, ...briefFields, ...chosenModelField });
const htmlPresentOrBuildSchema = Schema.Union([htmlPresentSchema, htmlBriefSchema]);
const widgetBriefSchema = Schema.Struct({ ...widgetFields, ...briefFields });
const chosenWidgetSchema = Schema.Struct({ widget: widgetBriefSchema, ...chosenModelField });

const markdownCreateSchema = Schema.Struct({
  description: descriptionSchema,
  id: artifactIdSchema,
  title: Schema.optionalKey(titleSchema),
  kind: Schema.Literal("markdown"),
  markdown: markdownSchema,
});
const fileCreateSchema = Schema.Struct({
  description: descriptionSchema,
  id: artifactIdSchema,
  title: Schema.optionalKey(titleSchema),
  kind: Schema.Literal("file"),
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)),
});
const artifactCreateSchema = Schema.Struct({
  artifact: Schema.Union([markdownCreateSchema, fileCreateSchema]),
});
const artifactReferenceSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
  Schema.isPattern(/^(?:cake:\/\/artifact\/)?[A-Za-z0-9][A-Za-z0-9._:-]*(?:@r[1-9][0-9]*)?$/),
);
const artifactResolveSchema = Schema.Struct({ reference: artifactReferenceSchema });
/** The size of an iPad on its side. */
const defaultCaptureViewport = { width: 1180, height: 820 };
const artifactCaptureSchema = Schema.Struct({
  reference: artifactReferenceSchema,
  viewport: Schema.optionalKey(WidgetCaptureViewport),
});
const widgetInstanceFields = {
  description: descriptionSchema,
  id: artifactIdSchema,
  title: titleSchema,
  initialState: jsonValueSchema,
  fallback: Schema.Struct({ markdown: markdownSchema }),
};
const widgetInstantiateSchema = Schema.Union([
  Schema.Struct({
    ...widgetInstanceFields,
    reference: artifactReferenceSchema.check(Schema.isPattern(/@r[1-9][0-9]*$/)),
  }),
  Schema.Struct({
    ...widgetInstanceFields,
    template: WidgetTemplateOrigin.fields.skill,
  }),
]);
const widgetTemplateUpdateSchema = Schema.Union([
  Schema.Struct({
    lineageId: artifactIdSchema,
    template: Schema.optionalKey(WidgetTemplateOrigin.fields.skill),
  }),
  Schema.Struct({
    lineageId: artifactIdSchema,
    check: Schema.Literal(true).annotate({
      description:
        "Only say whether an update is available. Compiles, renders and changes nothing.",
    }),
  }),
]);
const expectedRevisionSchema = Schema.Int.check(Schema.isGreaterThan(0));
const artifactUpdateSchema = Schema.Struct({
  description: descriptionSchema,
  lineageId: artifactIdSchema,
  expectedRevision: expectedRevisionSchema,
  title: Schema.optionalKey(titleSchema),
  edits: Schema.Array(
    Schema.Struct({
      oldText: markdownSchema,
      newText: Schema.String.check(Schema.isMaxLength(MAX_ARTIFACT_INPUT_BYTES)),
    }),
  ).check(Schema.isMinLength(1)),
});
const replacementFields = {
  lineageId: artifactIdSchema,
  expectedRevision: expectedRevisionSchema,
  title: Schema.optionalKey(titleSchema),
  description: descriptionSchema,
};
const markdownReplaceSchema = Schema.Struct({ ...replacementFields, markdown: markdownSchema });
const fileReplaceSchema = Schema.Struct({
  ...replacementFields,
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)),
});
const guideField = {
  guide: Schema.optionalKey(
    Schema.NullOr(WidgetGuide).annotate({
      description:
        "The widget's guide for agents that use it. Omit to keep the current one; null removes it.",
    }),
  ),
  commands: Schema.optionalKey(
    Schema.NullOr(WidgetCommandsSource).annotate({
      description:
        "The widget's commands for agents, as in widgets.present. Omit to keep the current ones; null removes them.",
    }),
  ),
};
/** Change nothing else, so the widget needs no source, build or picture. */
const guideReplaceSchema = Schema.Struct({
  ...replacementFields,
  ...guideField,
  guide: Schema.NullOr(WidgetGuide),
});
const commandsReplaceSchema = Schema.Struct({
  ...replacementFields,
  commands: Schema.NullOr(WidgetCommandsSource),
});
const widgetInstructionsFields = {
  ...replacementFields,
  ...guideField,
  instructions: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(262_144)),
};
const chosenReplaceSchema = Schema.Struct({ ...widgetInstructionsFields, ...chosenModelField });
const artifactReplaceSchema = Schema.Union([
  markdownReplaceSchema,
  fileReplaceSchema,
  Schema.Struct(widgetInstructionsFields),
  guideReplaceSchema,
  commandsReplaceSchema,
]);
const artifactReplaceOrBuildSchema = Schema.Union([
  ...artifactReplaceSchema.members,
  chosenReplaceSchema,
]);
/** Sessions whose own agent writes widgets send the revised source, never instructions. */
const authoredReplaceSchema = Schema.Union([
  markdownReplaceSchema,
  fileReplaceSchema,
  ...widgetSourceVariants({
    ...replacementFields,
    ...guideField,
    state: Schema.optionalKey(jsonValueSchema),
  }),
  guideReplaceSchema,
  commandsReplaceSchema,
]);
const authoredReplaceOrBuildSchema = Schema.Union([
  ...authoredReplaceSchema.members,
  chosenReplaceSchema,
]);
const authoredPresentSchema = Schema.Union([
  Schema.Struct({ widget: Schema.Union(widgetSourceVariants(widgetFields)) }),
  Schema.Struct({ accept: Schema.String.check(Schema.isUUID()) }),
]);
const authoredPresentOrBuildSchema = Schema.Union([
  ...authoredPresentSchema.members,
  chosenWidgetSchema,
]);
const artifactRestoreSchema = Schema.Struct({
  lineageId: artifactIdSchema,
  sourceRevision: expectedRevisionSchema,
  expectedRevision: expectedRevisionSchema,
});
const artifactLinkSchema = Schema.Struct({ reference: artifactReferenceSchema });
const artifactUnlinkSchema = Schema.Struct({ lineageId: artifactIdSchema });
const artifactSearchSchema = Schema.Struct({
  ...AgentListInput.fields,
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
});
const artifactSummarySchema = Schema.Struct({
  exactRef: ArtifactProjectionMetadata.fields.exactRef,
  kind: ArtifactProjectionMetadata.fields.kind,
  title: Schema.String.check(Schema.isMaxLength(256)),
  description: descriptionSchema,
});
const artifactListOutputSchema = Schema.Struct({
  total: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  nextOffset: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  artifacts: Schema.Array(artifactSummarySchema).check(Schema.isMaxLength(50)),
});
const artifactHistorySchema = Schema.Struct({
  ...AgentListInput.fields,
  lineageId: artifactIdSchema,
});

function artifactPage(metadata: readonly ArtifactProjectionMetadata[], input: AgentListInput) {
  const all = Schema.decodeUnknownSync(Schema.Array(ArtifactProjectionMetadata), {
    onExcessProperty: "error",
  })(metadata);
  const query = input.query?.toLowerCase();
  const selected = all.filter(
    (artifact) =>
      !query ||
      [
        artifact.lineageId,
        artifact.title ?? "",
        artifact.kind,
        artifact.exactRef,
        artifact.stableRef,
      ]
        .join("\n")
        .toLowerCase()
        .includes(query),
  );
  const { items, ...page } = agentListPage(selected, input);
  return {
    ...page,
    artifacts: items.map((artifact) => ({
      exactRef: artifact.exactRef,
      kind: artifact.kind,
      title: agentListLabel(artifact.title ?? artifact.lineageId),
      ...(artifact.description === undefined ? null : { description: artifact.description }),
    })),
  };
}

const widgetGuideGuidance =
  "guide tells agents how to use the finished widget. Write one if it has saved state that agents will read or change: what the data means, the best way to read and change it (paths, IDs, order, limits), what to avoid. A few lines, at most 8,000 characters. Cake gives it to each agent that starts to use the widget, in any project. Leave out how the widget was made.";
const widgetCommandsGuidance =
  "commands are small functions with which agents read and change the saved data: one short call instead of many edits. Worth it when the data is large or an edit touches several places. They run in Cake's sandbox, also while the widget is not open, and agents find them with the guide. See the widget authoring guide.";
const noChosenModel = "Another model can’t build widgets in this session. Leave out model.";
const exampleModel = {
  integration: "cake.codex",
  provider: "openai",
  modelId: "gpt-5.5",
  thinkingLevel: "off",
} as const;
const chosenWidgetExample = {
  input: {
    widget: {
      id: "budget-explorer",
      title: "Budget explorer",
      brief: "Compare two monthly budgets with sliders. For a team lead.",
      data: { currency: "EUR", budgets: [1200, 1500] },
      fallback: { markdown: "Budgets: €1,200 and €1,500 a month." },
    },
    model: exampleModel,
  },
};

function runtimeContext(context: CakeOperationExecutionContext) {
  const sessionId = context.runtime.sessionId;
  if (!sessionId) throw new Error("The Cake session is not ready");
  return { ...context.runtime, sessionId };
}

/** A five-option prototype stays one: saved choices name its option IDs. */
function assertPrototypeKept(current: { language: string; source: string }, next: string) {
  const previous = current.language === "react" ? readPrototypeSource(current.source) : undefined;
  if (!previous) return;
  const replacement = readPrototypeSource(next);
  if (
    !replacement ||
    previous.options.some((option) => !replacement.options.some((item) => item.id === option.id))
  )
    throw new Error(
      "Prototype revisions must preserve the manifest and all five stable option IDs",
    );
}

type WidgetPayload = Extract<CakeArtifactV1, { kind: "widget" }>["payload"];
const templateOrigin = (skill: string, source: string): WidgetTemplateOrigin => ({
  skill,
  sourceDigest: createHash("sha256").update(source).digest("hex"),
});
/** Widgets from before the origin was recorded name their template only in the brief of revision 1. */
const templateBrief =
  /^Reused implementation from skill:(.+)\. The caller supplied independent initialState;/;

const isInside = (root: string, path: string) => {
  const steps = relative(root, path);
  return !isAbsolute(steps) && steps.split(sep)[0] !== "..";
};

const stableReference = (value: string) =>
  value.startsWith("cake://artifact/") ? value : `cake://artifact/${value}`;

const notShown = {
  shown: false as const,
  notice:
    "Not shown to the user: this call is not part of a conversation. An agent can show the artifact in its own conversation with artifacts.present.",
};
const savedNotShown = {
  shown: false as const,
  notice:
    "The artifact was saved, but not shown to the user: this call is not part of a conversation. The user can open it in the artifact library, and an agent can show it in its own conversation with artifacts.present.",
};
/** `shown` is set only when a call that presents an artifact had nowhere to show it. */
const presentedArtifactSchema = Schema.Struct({
  ...ArtifactProjectionMetadata.fields,
  shown: Schema.optionalKey(Schema.Literal(false)),
  notice: Schema.optionalKey(Schema.String),
});

export const linkedArtifactSystemGuidance =
  "This session has linked artifacts. Use artifacts.list to inspect them when relevant.";

export function createCakeArtifactOperations(
  /** Keeps what each call showed. Without one, nothing can appear, and results say so. */
  host: CakeOperationHost | undefined,
  options: CakeArtifactOperationOptions,
): CakeOperationDefinition[] {
  const persist = async (
    input: CakeArtifactV1,
    sessionId: string,
    stagedState?: Parameters<CakeArtifactOperationOptions["persistArtifact"]>[1],
    inPlace = false,
  ) => {
    const artifact = parseArtifactInput(input);
    if (artifact.sessionId !== sessionId)
      throw new Error("Artifact sessionId does not match the active Pi session");
    if (inPlace) return options.persistArtifact(artifact, stagedState, true);
    return stagedState === undefined
      ? options.persistArtifact(artifact)
      : options.persistArtifact(artifact, stagedState);
  };
  /** Where the caller's conversation shows the artifact, if it can. */
  const conversationRow = (context: CakeOperationExecutionContext): CakeCardOrigin | undefined => {
    if (!host || context.withoutRow) return undefined;
    const origin = host.origin?.(context.toolCallId);
    if (origin) return origin;
    const assistantEntryId = runtimeContext(context).entryId;
    if (!assistantEntryId)
      throw new Error("Artifact creation requires an originating assistant message");
    return { assistantEntryId, toolCallId: context.toolCallId };
  };
  const show = async (
    record: ArtifactRecord,
    origin: CakeCardOrigin | undefined,
    presentation?: "selected-revision",
  ) => {
    if (!host || !origin) return;
    await host.appendEntry(
      "cake.artifact/v1",
      Schema.decodeUnknownSync(artifactPointerSchema)({
        protocol: "cake.artifact/v1",
        lineageId: record.artifact.id,
        revision: record.artifact.revision,
        kind: record.artifact.kind,
        digest: record.digest,
        ...(record.artifact.title === undefined ? null : { title: record.artifact.title }),
        stableRef: `cake://artifact/${record.artifact.id}`,
        exactRef: `cake://artifact/${record.artifact.id}@r${record.artifact.revision}`,
        origin,
        ...(presentation === undefined ? null : { presentation }),
      }),
    );
  };
  const widgetParent = (runtime: CakeOperationRuntime) =>
    options.widgetsFromBriefOnly ? undefined : widgetConversationFromOperation(runtime);
  const resolveArtifact = async (reference: string) => {
    if (!options.resolveArtifact) throw new Error("Artifact resolution is unavailable");
    return options.resolveArtifact(stableReference(reference));
  };

  const readArtifact = async (reference: string) => {
    if (!options.readArtifact) throw new Error("Artifact resolution is unavailable");
    return options.readArtifact(stableReference(reference));
  };

  const findTemplate = findWidgetTemplate(options.resolveWidgetTemplate, options.templateLibrary);

  /** The template that the widget still has the program of. Rejects when that is no template. */
  const unchangedTemplate = async ({
    id,
    payload,
  }: Extract<CakeArtifactV1, { kind: "widget" }>): Promise<string> => {
    let origin = payload.template;
    if (!origin) {
      const first = (await readArtifact(`${id}@r1`)).artifact;
      const skill =
        first.kind === "widget" ? templateBrief.exec(first.payload.brief)?.[1] : undefined;
      if (first.kind === "widget" && skill) origin = templateOrigin(skill, first.payload.source);
    }
    const adopt =
      "To replace its program with a template's and keep its saved data, name it in template.";
    if (!origin) throw new Error(`Widget ${id} was not made from a template. ${adopt}`);
    if (templateOrigin(origin.skill, payload.source).sourceDigest !== origin.sourceDigest)
      throw new Error(
        `The source of widget ${id} was changed after it came from template ${JSON.stringify(origin.skill)}. An update would discard those changes. ${adopt}`,
      );
    return origin.skill;
  };

  /** Reads files only, so it can run for every widget that a window shows. */
  const checkTemplate = async (lineageId: string): Promise<WidgetTemplateCheck> => {
    const { artifact: widget, workspacePath } = await readArtifact(lineageId);
    const exactRef = `cake://artifact/${widget.id}@r${widget.revision}`;
    const none = (reason: string, template?: string): WidgetTemplateCheck => ({
      updateAvailable: false,
      exactRef,
      ...(template === undefined ? null : { template }),
      reason,
    });
    if (widget.kind !== "widget") return none("Only widgets come from templates.");
    if (!findTemplate?.source) return none("Widget templates are unavailable in this session.");
    let name: string | undefined;
    try {
      name = await unchangedTemplate(widget);
      const template = await findTemplate.source(name);
      if (
        template.language === widget.payload.language &&
        template.source === widget.payload.source &&
        hasGuideOf(widget.payload, template)
      )
        return { updateAvailable: false, exactRef, template: name };
      const { cwd } = options;
      // Two checkouts can have different versions, and nothing says which one is newer.
      if (
        !template.library &&
        (cwd === undefined || (isInside(cwd, template.folder) && cwd !== workspacePath))
      )
        return none(
          `The program, guide or commands differ from template ${JSON.stringify(name)} in this session's folder, but the widget got it in ${workspacePath}. Which one is newer is unknown.`,
          name,
        );
      return { updateAvailable: true, exactRef, template: name };
    } catch (error) {
      return none(error instanceof Error ? error.message : String(error), name);
    }
  };

  // A caller without Pi's specialist writes its own widgets. There is no fallback between them.
  const authored =
    !options.generateInlineWidget && !options.reviseInlineWidget && options.renderAuthoredWidget
      ? createAuthoredWidgets(
          {
            renderAuthoredWidget: options.renderAuthoredWidget,
            requireImageResults: options.requireImageResults,
          },
          persist,
        )
      : undefined;
  const publishedWidget = (record: ArtifactRecord, origin: CakeCardOrigin | undefined) => {
    const exactRef = `cake://artifact/${record.artifact.id}@r${record.artifact.revision}`;
    return {
      artifactId: record.artifact.id,
      artifactRevision: record.artifact.revision,
      exactRef,
      digest: record.digest,
      previewEvidence: retainedWidgetPreviewEvidence(exactRef),
      ...(origin ? null : savedNotShown),
    };
  };

  const builds = createChosenModelBuilds(options, {
    persist,
    ...(host ? { show: (record, origin) => show(record, origin) } : null),
  });

  if (host?.on && options.hasLinkedArtifacts)
    host.on("before_agent_start", async (event) => {
      if (!(await options.hasLinkedArtifacts!())) return;
      return { systemPrompt: `${event.systemPrompt}\n\n${linkedArtifactSystemGuidance}` };
    });

  const operations: CakeOperationDefinition[] = [
    ...createCakeArtifactStateOperations(options),
    ...createSelectedDesignOperations(options),
    {
      command: "html.present",
      topic: "html",
      summary: "Show static HTML/CSS inline",
      guidance: [
        "For simple mockups, headers, layouts, and static visual explanations, author HTML/CSS directly here. No React, specialist or workspace file is needed.",
        "Self-contained HTML/CSS; supply colors/fonts, no host styles. Scripts/network/forms/parent access disabled. Use widgets.present for interaction/state and live theme.",
        "Use readable viewport/scrolling, not tiny screens. height: 120–1600px (default 240).",
        ...(builds ? chosenModelGuidance.html : []),
        "Already shown inline; artifacts.present shows it again. Inspect every alternative's rendered pixels before visual claims. Static HTML has no retained preview; disclose missing checks as published, visually unverified.",
      ],
      inputSchema: builds ? htmlPresentOrBuildSchema : htmlPresentSchema,
      outputSchema: builds
        ? Schema.Union([presentedArtifactSchema, ChosenModelHtmlResult])
        : presentedArtifactSchema,
      examples: [
        {
          input: {
            id: "header-options",
            title: "Three header styles",
            height: 360,
            html: "<style>header{padding:24px;margin:8px;border:1px solid #888}</style><header>Minimal Studio</header><header>Editorial</header><header>Modern Dark</header>",
          },
        },
        ...(builds
          ? [
              {
                input: {
                  id: "launch-timeline",
                  title: "Launch timeline",
                  height: 320,
                  brief: "A horizontal timeline of three milestones for the team.",
                  data: [{ date: "2026-03-02", name: "Beta" }],
                  model: exampleModel,
                },
              },
            ]
          : []),
      ],
      result:
        "Persisted exact-revision metadata; the static HTML renders inline in this conversation.",
      async execute(input, context) {
        const draft = Schema.decodeUnknownSync(htmlPresentOrBuildSchema)(input);
        const sessionId = runtimeContext(context).sessionId;
        const origin = conversationRow(context);
        if ("model" in draft) {
          if (!builds) throw new Error(noChosenModel);
          return builds.html({ ...draft, sessionId, origin }, context);
        }
        if (context.signal.aborted) throw new Error("HTML presentation was cancelled");
        const record = await persist(
          {
            protocol: "cake.artifact/v1",
            id: draft.id,
            sessionId,
            revision: 1,
            kind: "html",
            title: draft.title,
            ...(draft.description === undefined ? null : { description: draft.description }),
            payload: {
              html: draft.html,
              ...(draft.height === undefined ? null : { height: draft.height }),
            },
            fallback: { markdown: draft.title },
            interaction: { mode: "present" },
          },
          sessionId,
        );
        const resolved = await resolveArtifact(
          `cake://artifact/${record.artifact.id}@r${record.artifact.revision}`,
        );
        await show(record, origin);
        return origin ? resolved.metadata : { ...resolved.metadata, ...savedNotShown };
      },
    },
    {
      command: "artifacts.list",
      topic: "artifacts",
      summary: "List linked artifacts",
      guidance: [
        "Lists return metadata, not payloads. Resolve exact-revision files and read only what you need. Widget publication and artifacts.preview (Project Sessions only) supply a native image to the agent; the user's live inline rendering alone is not model-visible evidence.",
        "Stable cake://artifact/<id> references follow latest; exact @rN references are reproducible.",
      ],
      inputSchema: AgentListInput,
      examples: [{}],
      result:
        "Exact references, titles and kinds, total and nextOffset; resolve one reference for read-only files and full metadata.",
      outputSchema: artifactListOutputSchema,
      async execute(input) {
        if (!options.listArtifactMetadata) throw new Error("Artifact listing is unavailable");
        return artifactPage(
          await options.listArtifactMetadata(),
          Schema.decodeUnknownSync(AgentListInput)(input),
        );
      },
    },
    {
      command: "artifacts.search",
      topic: "artifacts",
      summary: "Search linked metadata",
      inputSchema: artifactSearchSchema,
      outputSchema: artifactListOutputSchema,
      examples: [{ input: { query: "design", limit: 20 } }],
      result: "Bounded matching artifact metadata; payload content is not searched or returned.",
      async execute(input) {
        if (!options.listArtifactMetadata) throw new Error("Artifact search is unavailable");
        return artifactPage(
          await options.listArtifactMetadata(),
          Schema.decodeUnknownSync(artifactSearchSchema)(input),
        );
      },
    },
    {
      command: "artifacts.history",
      topic: "artifacts",
      summary: "List immutable revisions",
      inputSchema: artifactHistorySchema,
      examples: [{ input: { lineageId: "design-plan", limit: 50 } }],
      result:
        "Exact revision references, titles and kinds, newest first; nextOffset continues, resolve-reference supplies files.",
      async execute(input) {
        if (!options.historyArtifact) throw new Error("Artifact history is unavailable");
        const parsed = Schema.decodeUnknownSync(artifactHistorySchema)(input);
        const all = [
          ...(await options.historyArtifact(stableReference(parsed.lineageId))),
        ].reverse();
        const { artifacts, ...page } = artifactPage(all, parsed);
        return { ...page, revisions: artifacts };
      },
    },
    {
      command: "artifacts.resolve-reference",
      topic: "artifacts",
      summary: "Resolve exact read-only files",
      guidance: [
        "An unlinked pasted URI is not readable. Explicitly link it first; temporary read leases are deferred until Cake has a durable lease owner.",
        "Inspect approved exact @rN preview pixels; selected variants need a screenshot with revision/state confirmed. Read projected source only as needed, not private history. Compare implementation pixels to that evidence.",
      ],
      inputSchema: artifactResolveSchema,
      outputSchema: ArtifactProjectionMetadata,
      examples: [{ input: { reference: "cake://artifact/design-plan@r1" } }],
      result: "Bounded metadata and canonical files for the selected exact revision.",
      async execute(input) {
        // SAFETY: CakeOperationRegistry parsed input with artifactResolveSchema.
        const parsed = input as typeof artifactResolveSchema.Type;
        return (await resolveArtifact(parsed.reference)).metadata;
      },
    },
    {
      command: "artifacts.present",
      topic: "artifacts",
      summary: "Show existing artifact",
      guidance: [
        "Show existing content without regeneration/replacement. Independent documents use widgets.instantiate.",
        "Stable references resolve the current source; exact @rN references select that immutable source revision. Widgets hydrate current lineage state in either case.",
        "Adds inline surface only; no revision/ownership/state change. Existing sandbox/renderer applies.",
        "Permanent chats link accessible refs during presentation. Project Sessions must artifacts.link first. Missing/inaccessible fails.",
        "User display is not agent inspection. preview is initial state; live pixels need screenshot with revision/state.",
      ],
      inputSchema: artifactResolveSchema,
      outputSchema: presentedArtifactSchema,
      examples: [{ input: { reference: "cake://artifact/architecture-map" } }],
      result: "Selected exact-revision metadata; the artifact renders inline in the conversation.",
      async execute(input, context) {
        // SAFETY: CakeOperationRegistry parsed input with artifactResolveSchema.
        const { reference } = input as typeof artifactResolveSchema.Type;
        const origin = conversationRow(context);
        const resolved = options.resolveArtifactForPresentation
          ? await options.resolveArtifactForPresentation(stableReference(reference))
          : await resolveArtifact(reference);
        if (context.signal.aborted) throw new Error("Artifact presentation was cancelled");
        await show(resolved.record, origin, "selected-revision");
        return origin ? resolved.metadata : { ...resolved.metadata, ...notShown };
      },
    },
    {
      command: "artifacts.preview",
      topic: "artifacts",
      summary: "Inspect initial-state preview",
      guidance: [
        "Use the user-approved exact @rN reference, never latest. Link an unlinked reference first. This returns the accepted review capture, not a new render or the private generation conversation.",
        "Initial state—not current interactive view. For selected variants, inspect screenshot matching revision AND state. Source is not visual proof.",
      ],
      inputSchema: Schema.Struct({
        reference: artifactReferenceSchema.check(Schema.isPattern(/@r[1-9][0-9]*$/)),
      }),
      examples: [{ input: { reference: "cake://artifact/architecture-map@r1" } }],
      result:
        "Exact revision metadata plus a native PNG image supplied to the agent. No source or generation history.",
      limitations: [
        "Historical revisions without a retained preview report an error; Cake never substitutes latest or regenerates an approved snapshot.",
        "Native image results require a direct cake tool call, not a structured codemode call. Alternatively read the resolved preview.png file with an image-capable read tool.",
      ],
      async execute(input) {
        // SAFETY: the operation schema validates the exact reference.
        const { reference } = input as { reference: string };
        const resolved = await resolveArtifact(reference);
        const artifact = resolved.record.artifact;
        if (artifact.kind !== "widget")
          throw new Error("Rendered previews are only available for widgets");
        if (!artifact.payload.preview)
          throw new Error(`No retained rendered preview for ${resolved.metadata.exactRef}`);
        return cakeOperationImageResult(
          {
            ...resolved.metadata,
            previewEvidence: retainedWidgetPreviewEvidence(resolved.metadata.exactRef),
          },
          [{ type: "image", ...artifact.payload.preview }],
        );
      },
    },
    {
      command: "artifacts.create",
      topic: "artifacts",
      summary: "Create Markdown/file artifact",
      guidance: [
        "Keep ordinary work/reports in chat. Text artifacts need a user request or shared durable spec; length/format alone does not qualify.",
        "Markdown is the readable content itself and does not need a separate fallback argument. This text/Markdown policy does not restrict non-text visual artifacts or explicitly requested file deliverables.",
        "Import a workspace file when the file itself is the reusable deliverable. Cake snapshots it; later workspace changes do not mutate the artifact.",
        "Choose a stable descriptive ID. Use artifacts.update for targeted Markdown edits or artifacts.replace for full replacements, file snapshots, and widget revision instructions, rather than creating a second ID.",
      ],
      inputSchema: artifactCreateSchema,
      examples: [
        {
          input: {
            artifact: {
              id: "design-plan",
              title: "Design plan",
              kind: "markdown",
              markdown: "# Design plan\n\nShared implementation spec for child sessions.",
            },
          },
        },
      ],
      result: "Bounded exact-revision metadata and the read-only projection path.",
      async execute(input, context) {
        // SAFETY: CakeOperationRegistry parsed input with artifactCreateSchema.
        const draft = (input as typeof artifactCreateSchema.Type).artifact;
        const origin = conversationRow(context);
        const sessionId = runtimeContext(context).sessionId;
        let artifact: CakeArtifactV1;
        if (draft.kind === "file") {
          if (!options.importArtifactFile)
            throw new Error("Workspace file artifact import is unavailable");
          const fileInput: ArtifactFileImportInput = {
            id: draft.id,
            path: draft.path,
            revision: 1,
          };
          if (draft.title !== undefined) fileInput.title = draft.title;
          artifact = await options.importArtifactFile(fileInput);
        } else {
          artifact = {
            protocol: "cake.artifact/v1",
            id: draft.id,
            sessionId,
            revision: 1,
            kind: "markdown",
            payload: { markdown: draft.markdown },
            fallback: { markdown: draft.markdown },
            interaction: { mode: "present" },
          };
          if (draft.title) artifact = { ...artifact, title: draft.title };
        }
        if (draft.description !== undefined)
          artifact = { ...artifact, description: draft.description };
        const record = await persist(artifact, sessionId);
        await show(record, origin);
        const { metadata } = await resolveArtifact(`cake://artifact/${record.artifact.id}@r1`);
        return origin ? metadata : { ...metadata, ...savedNotShown };
      },
    },
    {
      command: "artifacts.update",
      topic: "artifacts",
      summary: "Edit Markdown text",
      guidance: [
        "Read the current exact revision before editing. Send only changed blocks, not the complete document.",
        "Pi edit semantics: unique non-overlapping oldText against original revision, not incremental. Merge overlapping edits; no-op edits fail.",
        "Use an empty newText to delete a block. Keep oldText as small as possible while still unique. Cake publishes one new immutable revision and preserves the stable ID.",
        "Use artifacts.replace for full Markdown rewrites, replacement file snapshots, or widget revision instructions. Never edit read-only artifact projection files directly.",
      ],
      inputSchema: artifactUpdateSchema,
      examples: [
        {
          input: {
            lineageId: "design-plan",
            expectedRevision: 1,
            edits: [{ oldText: "Original sentence.", newText: "Revised sentence." }],
          },
        },
      ],
      result: "Bounded newly published revision metadata and its read-only projection path.",
      async execute(input, context) {
        // SAFETY: CakeOperationRegistry parsed input with artifactUpdateSchema.
        const update = input as typeof artifactUpdateSchema.Type;
        const origin = conversationRow(context);
        const resolved = await resolveArtifact(update.lineageId);
        const current = resolved.record;
        if (current.artifact.revision !== update.expectedRevision)
          throw new Error(
            `Artifact ${update.lineageId} is at revision ${current.artifact.revision}; expected ${update.expectedRevision}`,
          );
        if (current.artifact.kind !== "markdown")
          throw new Error(`Artifact ${update.lineageId} is ${current.artifact.kind}, not markdown`);
        // Pi edits staged bytes only; Cake still owns immutable revision publication.
        const markdown = await editText({
          workingDirectory: current.workspacePath,
          path: resolved.metadata.exactPath,
          text: current.artifact.payload.markdown,
          edits: update.edits,
          toolCallId: context.toolCallId,
          signal: context.signal,
        });
        if (context.signal.aborted) throw new Error("Artifact update was cancelled");
        const sessionId = runtimeContext(context).sessionId;
        let artifact: CakeArtifactV1 = {
          ...current.artifact,
          sessionId,
          revision: update.expectedRevision + 1,
          payload: { markdown },
          fallback: { markdown },
        };
        if (update.title !== undefined) artifact = { ...artifact, title: update.title };
        if (update.description !== undefined)
          artifact = { ...artifact, description: update.description };
        const record = await persist(artifact, sessionId);
        await show(record, origin);
        const { metadata } = await resolveArtifact(
          `cake://artifact/${record.artifact.id}@r${artifact.revision}`,
        );
        return origin ? metadata : { ...metadata, ...savedNotShown };
      },
    },
    {
      command: "artifacts.replace",
      topic: "artifacts",
      summary: "Replace content or revise widget source",
      guidance: [
        "Use for source/behavior changes, publishing a new revision. Live data: state.read/update; display: present; independent copy: widgets.instantiate.",
        authored
          ? "Markdown: complete replacement, or update for targeted edits. File: workspace-relative snapshot. Widget: the complete revised source, plus state only to change saved data. It returns a screenshot and a candidate to publish with widgets.present {accept}; see widgets.present.help. Language stays fixed."
          : "Markdown: complete replacement, or update for targeted edits. File: workspace-relative snapshot. Widget: revision instructions; rendered/reviewed before publication, returns PNG. Language stays fixed.",
        "A widget keeps its guide for agents through new source. guide with the change replaces it. guide alone publishes only that, without source, build or screenshot; write or correct one when you learn how to work with a widget well. The same goes for commands.",
        ...(builds ? chosenModelGuidance.replace : []),
      ],
      inputSchema: builds
        ? authored
          ? authoredReplaceOrBuildSchema
          : artifactReplaceOrBuildSchema
        : authored
          ? authoredReplaceSchema
          : artifactReplaceSchema,
      examples: [
        {
          input: {
            lineageId: "design-plan",
            expectedRevision: 1,
            markdown: "# Revised design plan\n\nUpdated.",
          },
        },
        ...(builds
          ? [
              {
                input: {
                  lineageId: "tap-counter",
                  expectedRevision: 1,
                  instructions: "Add a reset button. Keep the count.",
                  model: exampleModel,
                },
              },
            ]
          : []),
      ],
      result: "Bounded newly published revision metadata and its read-only projection path.",
      async execute(input, context) {
        // SAFETY: CakeOperationRegistry parsed input with one of these schemas.
        const update = input as
          | typeof artifactReplaceOrBuildSchema.Type
          | typeof authoredReplaceSchema.Type;
        const origin = conversationRow(context);
        const current = (await resolveArtifact(update.lineageId)).record;
        if (current.artifact.revision !== update.expectedRevision)
          throw new Error(
            `Artifact ${update.lineageId} is at revision ${current.artifact.revision}; expected ${update.expectedRevision}`,
          );
        const runtime = runtimeContext(context);
        const sessionId = runtime.sessionId;
        const revision = update.expectedRevision + 1;
        const guide = await prepareGuide(
          {
            ...("guide" in update ? { guide: update.guide } : null),
            ...("commands" in update ? { commands: update.commands } : null),
          },
          context.signal,
        );
        let artifact: CakeArtifactV1;
        let stagedState: Parameters<CakeArtifactOperationOptions["persistArtifact"]>[1];
        if ("markdown" in update) {
          if (current.artifact.kind !== "markdown")
            throw new Error(
              `Artifact ${update.lineageId} is ${current.artifact.kind}, not markdown`,
            );
          artifact = {
            ...current.artifact,
            revision,
            payload: { markdown: update.markdown },
            fallback: { markdown: update.markdown },
          };
          if (update.title) artifact = { ...artifact, title: update.title };
        } else if ("path" in update) {
          if (current.artifact.kind !== "file")
            throw new Error(`Artifact ${update.lineageId} is ${current.artifact.kind}, not a file`);
          if (!options.importArtifactFile)
            throw new Error("Workspace file artifact import is unavailable");
          const fileInput: ArtifactFileImportInput = {
            id: current.artifact.id,
            path: update.path,
            revision,
          };
          const title = update.title ?? current.artifact.title;
          if (title !== undefined) fileInput.title = title;
          artifact = await options.importArtifactFile(fileInput);
        } else {
          if (current.artifact.kind !== "widget")
            throw new Error(
              `Artifact ${update.lineageId} is ${current.artifact.kind}; ${"instructions" in update ? "revision instructions are" : "widget source, guides and commands are"} only valid for widgets`,
            );
          if (!("instructions" in update || "source" in update || "files" in update)) {
            const record = await persist(
              {
                ...current.artifact,
                sessionId,
                revision,
                payload: withGuide(current.artifact.payload, guide),
                ...(update.title === undefined ? null : { title: update.title }),
                ...(update.description === undefined ? null : { description: update.description }),
              },
              sessionId,
              undefined,
              // The widget looks the same, so it needs no second card.
              true,
            );
            return (await resolveArtifact(`cake://artifact/${record.artifact.id}@r${revision}`))
              .metadata;
          }
          if ("model" in update) {
            if (!builds) throw new Error(noChosenModel);
            if (!options.readArtifactState) throw new Error("Artifact state access is unavailable");
            const widget = current.artifact;
            return builds.revision(
              {
                ...update,
                guide,
                sessionId,
                origin,
                widget,
                state: await options.readArtifactState(update.lineageId),
                check: (source) => assertPrototypeKept(widget.payload, source),
              },
              context,
            );
          }
          if (!("instructions" in update)) {
            if (!authored) throw new Error("Widget source replacement is unavailable");
            if (!options.readArtifactState) throw new Error("Artifact state access is unavailable");
            const { version, value } = await options.readArtifactState(update.lineageId);
            const widget = current.artifact;
            // Another author's private build history no longer describes this source.
            const {
              generationSessionId: _history,
              builder: _builder,
              ...retained
            } = widget.payload;
            const saved = version === 0 ? undefined : value;
            return authored.stage(
              {
                source: update,
                language: widget.payload.language,
                brief: widget.payload.brief,
                initialState: update.state === undefined ? saved : update.state,
                ...(update.state === undefined
                  ? null
                  : { stagedState: { expectedVersion: version, value: update.state } }),
                check: (source) => assertPrototypeKept(widget.payload, source),
                artifact: (payload) => ({
                  ...widget,
                  sessionId,
                  revision,
                  payload: withGuide({ ...retained, ...payload }, guide),
                  ...(update.title === undefined ? null : { title: update.title }),
                  ...(update.description === undefined
                    ? null
                    : { description: update.description }),
                }),
              },
              context,
              sessionId,
            );
          }
          const generationSessionId = current.artifact.payload.generationSessionId;
          if (generationSessionId ? !options.reviseInlineWidget : !options.generateInlineWidget)
            throw new Error("Durable widget revision is unavailable");
          if (!options.readArtifactState) throw new Error("Artifact state access is unavailable");
          const latestState = await options.readArtifactState(update.lineageId);
          const revisionInput = {
            sessionId,
            language: current.artifact.payload.language,
            source: current.artifact.payload.source,
            brief: current.artifact.payload.brief,
            fallback: current.artifact.fallback.markdown,
            instructions: update.instructions,
            initialState: latestState.value,
            initialStateVersion: latestState.version,
            model: runtime.model,
            signal: context.signal,
            onProgress: widgetProgressReporter(context),
          };
          const generated = generationSessionId
            ? await options.reviseInlineWidget!({ ...revisionInput, generationSessionId })
            : await options.generateInlineWidget!({
                ...revisionInput,
                parentConversation: widgetParent(runtime),
                brief: `${revisionInput.brief}\n\nRequested renderer change: ${update.instructions}`,
                data: { source: revisionInput.source },
              });
          if (context.signal.aborted) throw new Error("Widget revision was cancelled");
          if (!generated.browser)
            throw new Error("Accepted widget revision has no retained browser output");
          if (generated.language !== current.artifact.payload.language)
            throw new Error("Widget revisions must preserve the source language");
          assertPrototypeKept(current.artifact.payload, generated.source);
          if (generated.state !== undefined)
            stagedState = {
              expectedVersion: latestState.version,
              value: generated.state,
            };
          const { builder: _builder, ...retained } = current.artifact.payload;
          artifact = {
            ...current.artifact,
            revision,
            payload: withGuide(
              {
                ...retained,
                source: generated.source,
                generationSessionId: generated.generationSessionId,
                preview: generated.preview,
                browser: generated.browser,
              },
              guide,
            ),
          };
          if (update.title) artifact = { ...artifact, title: update.title };
        }
        // The publishing session is revision provenance; the global lineage identity stays stable.
        artifact = {
          ...artifact,
          sessionId,
          ...(update.description === undefined ? null : { description: update.description }),
        };
        const record = await persist(artifact, sessionId, stagedState);
        await show(record, origin);
        const resolved = await resolveArtifact(
          `cake://artifact/${record.artifact.id}@r${revision}`,
        );
        const metadata = origin ? resolved.metadata : { ...resolved.metadata, ...savedNotShown };
        return record.artifact.kind === "widget" && record.artifact.payload.preview
          ? cakeOperationImageResult(
              {
                ...metadata,
                previewEvidence: retainedWidgetPreviewEvidence(metadata.exactRef),
              },
              [{ type: "image", ...record.artifact.payload.preview }],
            )
          : metadata;
      },
    },
    {
      command: "artifacts.restore",
      topic: "artifacts",
      summary: "Publish historical snapshot",
      inputSchema: artifactRestoreSchema,
      examples: [{ input: { lineageId: "design-plan", sourceRevision: 1, expectedRevision: 3 } }],
      result:
        "The newly published exact revision metadata and read-only path, plus a native image for widgets with a retained preview.",
      async execute(input, context) {
        if (!options.restoreArtifact) throw new Error("Artifact restore is unavailable");
        // SAFETY: CakeOperationRegistry parsed input with artifactRestoreSchema.
        const parsed = input as typeof artifactRestoreSchema.Type;
        const origin = conversationRow(context);
        const restored = await options.restoreArtifact(parsed);
        await show(restored.record, origin);
        const metadata = origin ? restored.metadata : { ...restored.metadata, ...savedNotShown };
        return restored.record.artifact.kind === "widget" &&
          restored.record.artifact.payload.preview
          ? cakeOperationImageResult(
              {
                ...metadata,
                previewEvidence: retainedWidgetPreviewEvidence(metadata.exactRef),
              },
              [{ type: "image", ...restored.record.artifact.payload.preview }],
            )
          : metadata;
      },
    },
    {
      command: "artifacts.link",
      topic: "artifacts",
      summary: "Link artifact reference",
      inputSchema: artifactLinkSchema,
      examples: [{ input: { reference: "cake://artifact/design-plan" } }],
      result: "The selected linked revision metadata. Linking appends no Pi pointer.",
      async execute(input) {
        if (!options.linkArtifact) throw new Error("Artifact linking is unavailable");
        // SAFETY: CakeOperationRegistry parsed input with artifactLinkSchema.
        const parsed = input as typeof artifactLinkSchema.Type;
        return options.linkArtifact(stableReference(parsed.reference));
      },
    },
    {
      command: "artifacts.unlink",
      topic: "artifacts",
      summary: "Remove effective artifact link",
      inputSchema: artifactUnlinkSchema,
      examples: [{ input: { lineageId: "design-plan" } }],
      result: "Confirmation only. Unlinking appends no Pi pointer and does not delete history.",
      async execute(input) {
        if (!options.unlinkArtifact) throw new Error("Artifact unlinking is unavailable");
        // SAFETY: CakeOperationRegistry parsed input with artifactUnlinkSchema.
        const parsed = input as typeof artifactUnlinkSchema.Type;
        await options.unlinkArtifact(parsed.lineageId);
        return { lineageId: parsed.lineageId, unlinked: true };
      },
    },
  ];

  const captureWidgetInstance = options.captureWidgetInstance;
  if (captureWidgetInstance)
    operations.push(
      ...createWidgetTemplateOperations(options),
      {
        command: "artifacts.capture",
        topic: "artifacts",
        summary: "See widget in its current saved state",
        inputSchema: artifactCaptureSchema,
        guidance: [
          'Use this when the user says "look at this" about a widget, for example a drawing on their iPad, or to check your own artifacts.state.update. artifacts.viewing says what is open and where.',
          "Cake renders the linked widget again with the saved state that every open view shares. The picture from publication is artifacts.preview, which only Project Sessions have.",
          "The picture is a new render: the user's scroll position, zoom, selection and unsaved input are not in it. Compare stateVersion with artifacts.state.read before you edit what you saw.",
          "Widgets only. Read other kinds with artifacts.resolve-reference; they have no state.",
        ],
        examples: [
          { input: { reference: "cake://artifact/floor-plan" } },
          {
            input: {
              reference: "cake://artifact/floor-plan",
              viewport: { width: 820, height: 1180 },
            },
          },
        ],
        result:
          "The exact revision, the version of the state in the picture, the size of the view and a native PNG image. Nothing is saved or shown to the user.",
        limitations: [
          "Needs a connected Cake desktop window. Data that a widget loads with its own backend tools is missing.",
          "Content outside the view is cut off, as in the widget itself. Pass viewport {width, height} for another size.",
          "Native image results require a direct cake tool call, not a structured codemode call.",
        ],
        async execute(input, context) {
          // SAFETY: CakeOperationRegistry parsed input with artifactCaptureSchema.
          const { reference, viewport = defaultCaptureViewport } =
            input as typeof artifactCaptureSchema.Type;
          if (!options.readArtifactState) throw new Error("Artifact state is unavailable");
          const { record, metadata } = await resolveArtifact(reference);
          const { artifact } = record;
          if (artifact.kind !== "widget")
            throw new Error(
              `Only widgets have a current state to look at. Read this ${artifact.kind} artifact with artifacts.resolve-reference.`,
            );
          const state = await options.readArtifactState(artifact.id);
          const image = await captureWidgetInstance({
            sessionId: runtimeContext(context).sessionId,
            browser: artifact.payload.browser,
            ...(state.version === 0 ? null : { initialState: state.value }),
            viewport,
            signal: context.signal,
          });
          return cakeOperationImageResult(
            { exactRef: metadata.exactRef, stateVersion: state.version, viewport: { ...viewport } },
            [{ type: "image", ...image }],
          );
        },
      },
      {
        command: "widgets.instantiate",
        topic: "widgets",
        summary: "Instantiate prepared widget",
        inputSchema: widgetInstantiateSchema,
        guidance: [
          "Supply template or exact linked reference, new ID and matching initialState. template is the name of a loaded skill with a widget template or of one of Cake's own templates, which every project and chat has: widgets.templates.list. On the same name the skill comes first.",
          "Use the complete call from the skill or from widgets.templates.read; no further reads, discovery or generation.",
          "Template mutable state and hardcoded seed data are not copied as authoritative data. Supply the complete independent document in initialState. Read the template source/state contract first if needed.",
          "For existing data/content use artifacts.state.read then artifacts.state.update. To show the same document again use artifacts.present. Only source/behavior changes or old hardcoded content need artifacts.replace.",
          "A fresh rendered initial-state capture is returned, not the template's preview. This is not a new model review and does not verify every interaction. Publication is inline; do not add a redundant embed.",
        ],
        examples: [
          {
            input: {
              id: "new-document",
              title: "New document",
              template: "editable-board",
              initialState: { elements: [] },
              fallback: { markdown: "Independent editable document." },
            },
          },
          {
            input: {
              id: "second-diagram",
              title: "Second diagram",
              reference: "cake://artifact/editable-diagram@r1",
              initialState: { nodes: [], edges: [] },
              fallback: { markdown: "Second independent diagram." },
            },
          },
        ],
        result:
          "New revision-one widget reference and fresh initial-state PNG, with explicit reuse execution facts. No generation or model review. A skill template is compiled once per session, at startup or on first use; one of Cake's own is read and compiled for each call.",
        async execute(input, context) {
          // SAFETY: CakeOperationRegistry parsed input with widgetInstantiateSchema.
          const instance = input as typeof widgetInstantiateSchema.Type;
          const runtime = runtimeContext(context);
          const origin = conversationRow(context);
          if (context.signal.aborted) throw new Error("Widget instantiation was cancelled");
          let reference: string;
          let implementation: WidgetTemplate;
          let template: WidgetTemplateOrigin | undefined;
          let guide: WidgetGuideChange;
          if ("reference" in instance) {
            reference = stableReference(instance.reference);
            const original = (await resolveArtifact(reference)).record.artifact;
            if (original.kind !== "widget")
              throw new Error("Widget instantiation requires a linked widget template");
            if (original.id === instance.id)
              throw new Error("Widget instantiation requires a new lineage ID");
            const { commands, ...program } = original.payload;
            implementation = program;
            template = program.template;
            guide = {
              ...(program.guide === undefined ? null : { guide: program.guide }),
              ...(commands === undefined ? null : { commands }),
            };
          } else {
            if (!findTemplate)
              throw new Error(
                `Widget templates are unavailable in this session. ${withoutTemplate}`,
              );
            try {
              implementation = await findTemplate(instance.template);
            } catch (error) {
              if (error instanceof WidgetTemplateMissing)
                throw new Error(`${error.message} ${withoutTemplate}`);
              throw error;
            }
            reference = `${implementation.library ? "template" : "skill"}:${instance.template}`;
            template = templateOrigin(instance.template, implementation.source);
            guide = await prepareGuide(implementation, context.signal);
          }
          const preview = await captureWidgetInstance({
            sessionId: runtime.sessionId,
            browser: implementation.browser,
            initialState: instance.initialState,
            signal: context.signal,
          });
          if (context.signal.aborted) throw new Error("Widget instantiation was cancelled");
          let payload: WidgetPayload = {
            language: implementation.language,
            source: implementation.source,
            browser: implementation.browser,
            brief: `Reused implementation from ${reference}. The caller supplied independent initialState; artifact-scoped mutable state is authoritative for this document.`,
            preview,
            ...(template ? { template } : null),
          };
          if (implementation.generationSessionId)
            payload = { ...payload, generationSessionId: implementation.generationSessionId };
          const record = await persist(
            {
              protocol: "cake.artifact/v1",
              id: instance.id,
              sessionId: runtime.sessionId,
              revision: 1,
              kind: "widget",
              title: instance.title,
              ...(instance.description === undefined
                ? null
                : { description: instance.description }),
              payload: withGuide(payload, guide),
              fallback: instance.fallback,
              interaction: { mode: "present" },
            },
            runtime.sessionId,
            { expectedVersion: 0, value: instance.initialState },
          );
          await show(record, origin);
          const exactRef = `cake://artifact/${record.artifact.id}@r1`;
          return cakeOperationImageResult(
            {
              artifactId: record.artifact.id,
              artifactRevision: 1,
              exactRef,
              digest: record.digest,
              previewEvidence: retainedWidgetPreviewEvidence(exactRef),
              ...(origin ? null : savedNotShown),
              execution: {
                reusedFrom: reference,
                retainedBrowserOutput: true,
                generated: false,
                compiled: implementation.library === true,
                modelReviewed: false,
              },
            },
            [{ type: "image", ...preview }],
          );
        },
      },
      {
        command: "widgets.update-from-template",
        topic: "widgets",
        summary: "Update widget to its current template",
        inputSchema: widgetTemplateUpdateSchema,
        guidance: [
          "For a widget made with widgets.instantiate {template}, when the template was fixed or extended. It gets the template's current program, guide and commands as a new revision and keeps its ID, links, attachments, backend runtime and saved state. Open views change to it.",
          "Cake finds the template by its recorded name, as widgets.instantiate does: first the skills whose templates this chat can use, then Cake's own templates. It reads the files again and compiles them. So a widget from a skill also finds one of Cake's own templates that has the skill's name.",
          "Before publishing, Cake renders the new program with the current saved state. If the template is missing, does not compile or fails to render, nothing changes and the error says why. Check the returned picture too: a program can render and still misread older data.",
          "Cake never converts saved state. If the new program needs another format, change the data with artifacts.state.update.",
          "A widget that no template made, or whose source was changed since, is refused. Pass template with a name to adopt that template anyway: it replaces the widget's own program, including those changes, and keeps the saved state. Ask the user first unless they already want that.",
          "The user has the same as an Update button on Cake's toolbar of the widget. check: true says whether it shows, without compiling or rendering: only the source, the guide and the commands are compared, so newer widget libraries or a newer widget runtime alone are no update there.",
          "To undo, publish the previous revision again with artifacts.restore, where available. Saved state is not part of a revision.",
        ],
        examples: [
          { input: { lineageId: "floor-plan" } },
          { input: { lineageId: "hand-written-board", template: "editable-board" } },
          { input: { lineageId: "floor-plan", check: true } },
        ],
        result:
          "With check: updateAvailable, the compared revision and, if nothing can be compared, the reason. Otherwise: updated: true with the new exact reference, the previous one and a PNG of the current saved state; or updated: false when the widget already has the current program, with nothing published.",
        limitations: [
          "Needs a connected Cake desktop window for the picture.",
          "Only this widget changes. Copies and other widgets of the same template need their own call.",
          "A template's program includes its installed widget libraries and Cake's widget runtime, so new versions of those count as an update too.",
        ],
        async execute(input, context) {
          // SAFETY: CakeOperationRegistry parsed input with widgetTemplateUpdateSchema.
          const update = input as typeof widgetTemplateUpdateSchema.Type;
          if ("check" in update) return toJsonValue(await checkTemplate(update.lineageId));
          const { sessionId } = runtimeContext(context);
          const origin = conversationRow(context);
          if (!findTemplate) throw new Error("Widget templates are unavailable in this session.");
          if (!options.readArtifactState) throw new Error("Artifact state is unavailable");
          const current = await resolveArtifact(update.lineageId);
          const widget = current.record.artifact;
          if (widget.kind !== "widget")
            throw new Error(
              `Artifact ${update.lineageId} is ${widget.kind}. Only widgets can be updated from a template.`,
            );
          const skill = update.template ?? (await unchangedTemplate(widget));
          const found = await findTemplate(skill, { current: true });
          const { language, source, browser } = found;
          if (context.signal.aborted) throw new Error("Widget update was cancelled");
          if (
            language === widget.payload.language &&
            source === widget.payload.source &&
            hasGuideOf(widget.payload, found) &&
            browser.digest === widget.payload.browser.digest
          )
            return {
              updated: false,
              template: skill,
              exactRef: current.metadata.exactRef,
              notice:
                "The widget already has the template's current program, guide and commands. Nothing was published.",
            };
          assertPrototypeKept(widget.payload, source);
          const guide = await prepareGuide(found, context.signal);
          const state = await options.readArtifactState(widget.id);
          const preview = await captureWidgetInstance({
            sessionId,
            browser,
            ...(state.version === 0 ? null : { initialState: state.value }),
            signal: context.signal,
          });
          if (context.signal.aborted) throw new Error("Widget update was cancelled");
          // Another author's private build history no longer describes this source.
          const { generationSessionId: _history, builder: _builder, ...retained } = widget.payload;
          // No staged state: what the user saved meanwhile stays. A newer source revision conflicts.
          const record = await persist(
            {
              ...widget,
              sessionId,
              revision: widget.revision + 1,
              payload: withGuide(
                {
                  ...retained,
                  language,
                  source,
                  browser,
                  preview,
                  template: templateOrigin(skill, source),
                },
                guide,
              ),
            },
            sessionId,
            undefined,
            origin === undefined,
          );
          await show(record, origin);
          return cakeOperationImageResult(
            {
              updated: true,
              template: skill,
              previousRef: current.metadata.exactRef,
              ...publishedWidget(record, origin),
            },
            [{ type: "image", ...preview }],
          );
        },
      },
    );

  if (authored)
    operations.push({
      command: "widgets.present",
      topic: "widgets",
      summary: "Write, check and publish an interactive widget",
      guidance: [
        "Prefer inline Markdown when it is enough, and html.present for static HTML. Use a widget for interaction or saved state.",
        ...(options.templateLibrary ? [checkTemplatesFirst] : []),
        ...authoredWidgetGuidance,
        ...(builds ? chosenModelGuidance.widget : []),
        widgetGuideGuidance,
        widgetCommandsGuidance,
        "brief records the purpose, audience and facts for later revisions. initialState is the widget's first saved JSON.",
        "Data: artifacts.state.read/update. Show again: artifacts.present. Independent copy: widgets.instantiate. Change source or behavior: artifacts.replace with the new source.",
      ],
      inputSchema: builds ? authoredPresentOrBuildSchema : authoredPresentSchema,
      examples: [
        {
          input: {
            widget: {
              id: "tap-counter",
              title: "Tap counter",
              language: "html",
              brief: "A counter that keeps its value.",
              source:
                "<!doctype html><html><body><button>0</button><script>const b=document.querySelector('button');cakeArtifact.subscribe(()=>{const s=cakeArtifact.getSnapshot();if(s.hydrated)b.textContent=s.value.count});b.onclick=()=>{const s=cakeArtifact.getSnapshot();return cakeArtifact.replace({count:s.value.count+1},s.version)};</script></body></html>",
              initialState: { count: 0 },
              fallback: { markdown: "A counter." },
            },
          },
        },
        ...(builds ? [chosenWidgetExample] : []),
      ],
      result:
        "For source: a candidate ID, render diagnostics and a screenshot; nothing is published. For accept: the published widget ID, revision, digest and exact reference, shown on this tool call.",
      limitations: [
        "The complete widget, including source and screenshot, must fit the 1 MiB artifact limit.",
        "Sandboxed: no parent page, Node, Electron or network access, and only installed React libraries.",
        "The screenshot covers one initial state, not every interaction, theme or size.",
      ],
      async execute(input, context) {
        const request = Schema.decodeUnknownSync(authoredPresentOrBuildSchema)(input);
        const { sessionId } = runtimeContext(context);
        if ("model" in request) {
          if (!builds) throw new Error(noChosenModel);
          const guide = await prepareGuide(request.widget, context.signal);
          return builds.widget(
            { ...request, guide, sessionId, origin: conversationRow(context) },
            context,
          );
        }
        if ("accept" in request) {
          const origin = conversationRow(context);
          const record = await authored.publish(request.accept, sessionId, context.signal);
          await show(record, origin);
          return publishedWidget(record, origin);
        }
        const { widget } = request;
        const { id, title, description, brief, fallback, initialState } = widget;
        const guide = await prepareGuide(widget, context.signal);
        return authored.stage(
          {
            source: widget,
            language: widget.language ?? "react",
            brief,
            initialState,
            ...(initialState === undefined
              ? null
              : { stagedState: { expectedVersion: 0, value: initialState } }),
            artifact: (payload) => ({
              protocol: "cake.artifact/v1",
              id,
              sessionId,
              revision: 1,
              kind: "widget",
              title,
              ...(description === undefined ? null : { description }),
              payload: withGuide(payload, guide),
              fallback,
              interaction: { mode: "present" },
            }),
          },
          context,
          sessionId,
        );
      },
    });

  if (options.generateInlineWidget)
    operations.push({
      command: "widgets.present",
      topic: "widgets",
      summary: "Generate interactive widget",
      guidance: [
        "Prefer ordinary inline Markdown—including Mermaid and small tables—whenever it communicates the result clearly. Create a widget only for a substantial, reusable, or genuinely interactive/visual deliverable, especially when requested.",
        ...(options.templateLibrary ? [checkTemplatesFirst] : []),
        "Static HTML: html.present. Interactive generation: supply goal, audience, verified facts, bounded data and Markdown fallback; specialist writes source.",
        "Data: state.read/update. Show: artifacts.present. Independent copy: widgets.instantiate exact reference. Source/behavior: artifacts.replace.",
        "Accepted PNG is initial state, not live selection. Before implementation inspect matching revision AND selected-state pixels; request a screenshot for live state. Compare real implementation pixels; source/descriptions are not visual proof.",
        "language: html for inline CSS/JS without packages/JSX; react (default) for components/libraries/prototype manifests. Repairs preserve language.",
        "HTML: cakeArtifact read/getSnapshot/subscribe/replace(value,expectedVersion)/update(edits,expectedVersion). React: @cake/artifact-sdk. Await hydration; JSON only; handle conflicts.",
        "Speech: globalThis.cakeSpeech (HTML) or useSpeech (React); speak/pause/resume/stop, sentence progress. Request in brief. One speaker; closes stop it.",
        ...(builds ? chosenModelGuidance.widget : []),
        widgetGuideGuidance,
        widgetCommandsGuidance,
        "Specialist uses domain skills/installed libraries. initialState is artifact JSON. Describe relationships/interactions, not pixel coordinates.",
        "Already shown inline. Show again with artifacts.present, not regeneration/duplicate embeds. Exact refs preserve historical content.",
      ],
      inputSchema: builds
        ? Schema.Union([Schema.Struct({ widget: widgetSchema }), chosenWidgetSchema])
        : Schema.Struct({ widget: widgetSchema }),
      examples: [
        {
          input: {
            widget: {
              id: "architecture-map",
              title: "Architecture map",
              brief: "An interactive dependency map with selectable nodes and a detail panel.",
              fallback: { markdown: "Architecture dependency map." },
            },
          },
        },
        ...(builds ? [chosenWidgetExample] : []),
      ],
      result:
        "The persisted widget ID, revision, digest and exact reference plus its accepted review PNG as a native model-visible image; no generated source or private branch history.",
      limitations: [
        "The immutable snapshot, including accepted PNG bytes, must fit the existing 1 MiB serialized artifact limit. Oversized publication fails rather than silently omitting the preview.",
        "Widgets use the sandboxed Cake SDK: structured Cake tool calls, view-local current session, host-owned events/polling, instance JSON state and read-aloud. No parent DOM, Node or Electron access; CSP blocks fetch/XHR/WebSocket. Widgets cannot manage attachments or permissions. Background work requires an explicit backend runtime/schedule. HTML has no external dependencies; React libraries must already be installed. Ask for dependency authorization outside generation.",
        !options.widgetsFromBriefOnly
          ? "Generation inherits the caller's ancestor context at creation time, excluding sibling branches and unfinished tool calls. Revisions follow the artifact's generation branch, not later parent messages."
          : "Permanent chats generate in a private conversation from the supplied brief/data, without inheriting chat history. Include all verified context needed by the specialist.",
        "Every successfully rendered candidate is reviewed from an actual Cake Electron screenshot. Private review history stays private; only the accepted capture is retained in the immutable artifact snapshot and supplied to the caller. The capture covers one bounded initial state, not every interaction, theme, or viewport.",
      ],
      async execute(input, context) {
        // SAFETY: CakeOperationRegistry parsed this value with the definition's input schema.
        const request = input as
          | { widget: typeof widgetSchema.Type }
          | typeof chosenWidgetSchema.Type;
        if ("model" in request) {
          if (!builds) throw new Error(noChosenModel);
          return builds.widget(
            {
              ...request,
              guide: await prepareGuide(request.widget, context.signal),
              sessionId: runtimeContext(context).sessionId,
              origin: conversationRow(context),
            },
            context,
          );
        }
        const { guide: _guide, commands: _commands, ...widget } = request.widget;
        const guide = await prepareGuide(request.widget, context.signal);
        const serialized = JSON.stringify(widget);
        if (new TextEncoder().encode(serialized).byteLength > 262_144)
          throw new Error("Widget brief exceeds the 262144-byte limit");
        const runtime = runtimeContext(context);
        const sessionId = runtime.sessionId;
        const origin = conversationRow(context);
        const generated = await options.generateInlineWidget!({
          sessionId,
          parentConversation: widgetParent(runtime),
          brief: widget.brief,
          language: widget.language ?? "react",
          data: widget.data,
          initialState: widget.initialState,
          fallback: widget.fallback.markdown,
          model: runtime.model
            ? { provider: runtime.model.provider, id: runtime.model.id }
            : undefined,
          signal: context.signal,
          onProgress: widgetProgressReporter(context),
        });
        if (context.signal.aborted) throw new Error("Widget generation was cancelled");
        if (!generated.browser) throw new Error("Accepted widget has no retained browser output");
        const record = await persist(
          {
            protocol: "cake.artifact/v1",
            id: widget.id,
            sessionId,
            revision: 1,
            kind: "widget",
            title: widget.title,
            ...(widget.description === undefined ? null : { description: widget.description }),
            payload: withGuide(
              {
                language: generated.language,
                source: generated.source,
                brief: serialized,
                generationSessionId: generated.generationSessionId,
                preview: generated.preview,
                browser: generated.browser,
              },
              guide,
            ),
            fallback: widget.fallback,
            interaction: { mode: "present" },
          },
          sessionId,
          generated.state !== undefined || widget.initialState !== undefined
            ? {
                expectedVersion: 0,
                value:
                  generated.state !== undefined ? generated.state : (widget.initialState ?? null),
              }
            : undefined,
        );
        await show(record, origin);
        if (record.artifact.kind !== "widget" || !record.artifact.payload.preview)
          throw new Error("Published widget is missing its accepted preview");
        return cakeOperationImageResult(publishedWidget(record, origin), [
          { type: "image", ...record.artifact.payload.preview },
        ]);
      },
    });

  return operations;
}
