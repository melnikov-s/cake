import { Schema } from "effect";
import type { CakeOperationExecutionContext } from "../../contracts/agent/cake-operation";
import { cakeOperationImageResult } from "../../contracts/agent/cake-operation";
import {
  parseArtifactInput,
  type ArtifactRecord,
  type CakeArtifactV1,
} from "../../contracts/artifacts/artifact-contract";
import type { CakeArtifactOperationOptions } from "../../contracts/artifacts/artifact-agent-control";
import type { ArtifactStagedState } from "../../contracts/artifacts/artifact-state";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import {
  inlineWidgetSourceSchema,
  type InlineWidgetLanguage,
} from "../../contracts/widgets/inline-widget-contract";
import type { AuthoredWidgetRender } from "../../contracts/widgets/widget-generation";
import { WIDGET_REVIEW_STATUS } from "../../contracts/widgets/widget-view-evidence";
import {
  inlineWidgetLayoutRequirements,
  inlineWidgetSandboxRequirements,
  widgetRequirements,
} from "../../services/widgets/widget-authoring-requirements";
import {
  assertWidgetFileSize,
  widgetFilesFromSource,
  widgetPath,
  widgetStatePath,
} from "../../services/widgets/widget-files";

type WidgetArtifact = Extract<CakeArtifactV1, { kind: "widget" }>;

/** Enough for a few alternatives in progress; each holds a compiled bundle in memory. */
const maximumCandidates = 4;
const pendingBrowser = { digest: "0".repeat(64) };

const sourceField = { source: inlineWidgetSourceSchema };
const filesField = { files: Schema.Record(Schema.String, Schema.String) };

/** Exactly one of the two: a single module or document, or the named files of a prototype. */
export const widgetSourceVariants = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  [
    Schema.Struct({ ...fields, ...sourceField }),
    Schema.Struct({ ...fields, ...filesField }),
  ] as const;
export type WidgetSourceInput = { readonly source: string } | { readonly files: object };

export const authoredWidgetGuidance = [
  "You write this widget yourself, unless the user names another model to build it. Send the complete source. Cake compiles it, renders it in the sandbox and returns a screenshot without showing the user anything.",
  'Check the screenshot. If it is right, publish it with {"accept":"<candidate>"}. Otherwise send corrected source, which makes a new candidate. Compile and runtime errors come back as errors with nothing published.',
  "Send source as one HTML document or one React module. Only a five-option prototype uses files instead: widget/chooser.tsx, widget/options/<id>.tsx and widget/shared/<id>.tsx.",
  `React: ${widgetRequirements("react")}`,
  `HTML: ${widgetRequirements("html")}`,
  inlineWidgetLayoutRequirements,
  inlineWidgetSandboxRequirements,
];

function widgetFiles(input: WidgetSourceInput, language: InlineWidgetLanguage) {
  if ("source" in input) return widgetFilesFromSource(input.source, language);
  return Object.fromEntries(
    Object.entries(Schema.decodeUnknownSync(filesField.files)(input.files)).map(([name, text]) => {
      const path = widgetPath(name);
      if (!path || path === widgetStatePath)
        throw new Error(
          `${name} is not a widget file. Use widget/chooser.tsx, widget/options/<id>.tsx and widget/shared/<id>.tsx, or send source.`,
        );
      assertWidgetFileSize(text);
      return [path, text];
    }),
  );
}

interface Candidate {
  readonly artifact: WidgetArtifact;
  readonly stagedState?: ArtifactStagedState;
  readonly retain: AuthoredWidgetRender["retain"];
}

/**
 * Widgets written by the calling agent. The same compile, sandboxed render and
 * look-before-publishing steps as Pi's specialist, with the agent as author and reviewer.
 * Candidates are private to the open session and vanish with it.
 */
export function createAuthoredWidgets(
  options: Pick<CakeArtifactOperationOptions, "requireImageResults"> &
    Required<Pick<CakeArtifactOperationOptions, "renderAuthoredWidget">>,
  persist: (
    artifact: CakeArtifactV1,
    sessionId: string,
    stagedState?: ArtifactStagedState,
  ) => Promise<ArtifactRecord>,
) {
  const candidates = new Map<string, Candidate>();
  return {
    async stage(
      input: {
        readonly source: WidgetSourceInput;
        readonly language: InlineWidgetLanguage;
        readonly initialState?: JsonValue;
        readonly stagedState?: ArtifactStagedState;
        readonly artifact: (payload: WidgetArtifact["payload"]) => WidgetArtifact;
        readonly brief: string;
        /** Extra rules for a revision, applied to the assembled source. */
        readonly check?: (source: string) => void;
      },
      { toolCallId, signal }: CakeOperationExecutionContext,
      sessionId: string,
    ) {
      await options.requireImageResults?.(toolCallId);
      const { source, preview, diagnostics, retain } = await options.renderAuthoredWidget({
        sessionId,
        language: input.language,
        files: widgetFiles(input.source, input.language),
        ...(input.initialState === undefined ? null : { initialState: input.initialState }),
        signal,
      });
      input.check?.(source);
      const artifact = input.artifact({
        language: input.language,
        source,
        brief: input.brief,
        preview,
        browser: pendingBrowser,
      });
      // Reports an oversized or invalid widget now, not after the agent has reviewed it.
      parseArtifactInput(artifact);
      const candidate = crypto.randomUUID();
      candidates.set(candidate, {
        artifact,
        retain,
        ...(input.stagedState ? { stagedState: input.stagedState } : null),
      });
      for (const id of candidates.keys()) {
        if (candidates.size <= maximumCandidates) break;
        candidates.delete(id);
      }
      return cakeOperationImageResult(
        {
          status: WIDGET_REVIEW_STATUS,
          candidate,
          diagnostics: [...diagnostics],
          next: `Not published yet. If the screenshot is right, call widgets.present with {"accept":"${candidate}"}. Otherwise send corrected source.`,
        },
        [{ type: "image", ...preview }],
      );
    },
    async publish(id: string, sessionId: string, signal: AbortSignal) {
      const candidate = candidates.get(id);
      if (!candidate)
        throw new Error(
          `Widget candidate ${id} is no longer held. Cake keeps the latest ${maximumCandidates} until they are published or the session reopens. Send the source again.`,
        );
      const browser = await candidate.retain();
      signal.throwIfAborted();
      const { artifact } = candidate;
      const record = await persist(
        { ...artifact, sessionId, payload: { ...artifact.payload, browser } },
        sessionId,
        candidate.stagedState,
      );
      candidates.delete(id);
      return record;
    },
  };
}
