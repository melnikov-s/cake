import { Schema } from "effect";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import type { CakeArtifactOperationOptions } from "../../contracts/artifacts/artifact-agent-control";
import {
  ArtifactStateReceipt,
  ArtifactStateReplacement,
  ArtifactStateUpdate,
} from "../../contracts/artifacts/artifact-state";
import { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import { aboutWidgetGuide, WidgetGuide } from "../../contracts/widgets/widget-guide";
import {
  artifactStateForPrograms,
  ArtifactStateRead,
  ArtifactStateReadResult,
  readArtifactStatePart,
} from "../../contracts/artifacts/artifact-state-parts";

const GuideInput = Schema.Struct({ lineageId: ArtifactLineageId });
const GuideResult = Schema.Union([
  Schema.Struct({
    exactRef: Schema.String,
    about: Schema.String,
    guide: Schema.NullOr(WidgetGuide),
    commands: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ guide: Schema.Null }),
]);

export function createCakeArtifactStateOperations(
  options: CakeArtifactOperationOptions,
): CakeOperationDefinition[] {
  return [
    {
      command: "artifacts.guide",
      topic: "artifacts",
      summary: "Read how to use a widget",
      inputSchema: GuideInput,
      outputSchema: GuideResult,
      examples: [{ input: { lineageId: "editable-diagram" } }],
      result:
        "The guide that the widget's author wrote for agents, the revision it belongs to and how far it applies. guide is null for a widget without one. commands lists the widget's commands for artifacts.call and their inputs, if it has any.",
      guidance: [
        "You rarely need this: Cake adds the guide to the result of your first call that works with the widget, and again after your context was compacted. Use it in a program, or when you lost the guide.",
      ],
      async execute(input): Promise<JsonValue> {
        if (!options.readArtifactState || !options.readWidgetGuide)
          throw new Error("Widget guides are unavailable");
        const { lineageId } = Schema.decodeUnknownSync(GuideInput)(input);
        // Fails with the reason when the caller has no access to the widget.
        await options.readArtifactState(lineageId);
        const guide = await options.readWidgetGuide(lineageId);
        if (!guide) return { guide: null };
        const { exactRef, text = null, commands } = guide;
        return {
          exactRef,
          about: aboutWidgetGuide(exactRef),
          guide: text,
          ...(commands === undefined ? null : { commands }),
        };
      },
    },
    {
      command: "artifacts.state.read",
      topic: "artifacts",
      summary: "Read live widget state, whole or in parts",
      inputSchema: ArtifactStateRead,
      outputSchema: ArtifactStateReadResult,
      examples: [
        { input: { lineageId: "editable-diagram", path: "/elements", fields: ["id", "type"] } },
      ],
      result:
        "Current JSON value and stale-write version (not artifact revision/history). A page has items by array index or object key, total, and nextOffset when there is more. A large value gives an overview: what it holds, how long the parts are and how to read them.",
      guidance: [
        "If the widget has commands, they are shorter than this: see its guide or artifacts.tools.",
        "Start with lineageId only. For large state, read just what the task needs: path is a JSON pointer, fields selects fields of each array entry or of the object at path, offset and limit page an array, object or string.",
        "State belongs to the artifact lineage, not a session or revision. Every linked view observes the same current value. State writes do not append transcript pointers or artifact revisions.",
        "Read/update live state, then artifacts.present. Independent documents use widgets.instantiate with new ID/state.",
      ],
      async execute(input) {
        if (!options.readArtifactState) throw new Error("Artifact state is unavailable");
        const { lineageId, ...part } = Schema.decodeUnknownSync(ArtifactStateRead)(input);
        return artifactStateForPrograms(
          readArtifactStatePart(await options.readArtifactState(lineageId), part),
        );
      },
    },
    {
      command: "artifacts.state.replace",
      topic: "artifacts",
      summary: "Replace live state; no revision",
      guidance: [
        "Read first; pass expectedVersion. update edits data; replace changes source. present shows; instantiate copies.",
      ],
      inputSchema: ArtifactStateReplacement,
      outputSchema: ArtifactStateReceipt,
      examples: [
        { input: { lineageId: "editable-diagram", expectedVersion: 0, value: { nodes: [] } } },
      ],
      result:
        "The new version and what changed, by path; was is a short earlier value. A stale version fails without mutation.",
      async execute(input) {
        if (!options.replaceArtifactState) throw new Error("Artifact state is unavailable");
        return options.replaceArtifactState(
          Schema.decodeUnknownSync(ArtifactStateReplacement)(input),
        );
      },
    },
    {
      command: "artifacts.state.update",
      topic: "artifacts",
      summary: "Edit JSON-pointer state paths",
      inputSchema: ArtifactStateUpdate,
      outputSchema: ArtifactStateReceipt,
      examples: [
        {
          input: {
            lineageId: "editable-diagram",
            expectedVersion: 1,
            edits: [{ op: "set", path: "/title", value: "Updated" }],
          },
        },
      ],
      result:
        "The new version and what changed, in the order of the edits: path, change, and a short earlier value as was. All edits succeed together or nothing changes.",
      guidance: [
        "Edit existing data/content here without generation or compilation. Display with artifacts.present; use widgets.instantiate for an independent document, artifacts.replace for source/behavior changes or old hardcoded content.",
        "Read the parts you change first; expectedVersion required. The next edit can use the returned version without another read. JSON pointers: ~0/~1, /- appends, empty sets root. Parents must exist; edits run in order.",
        "If someone saved meanwhile, edits of other places still go through; list entries are found by id. A clash on the same place saves nothing and names the path: read it again, then decide.",
      ],
      async execute(input) {
        if (!options.updateArtifactState) throw new Error("Artifact state is unavailable");
        return options.updateArtifactState(Schema.decodeUnknownSync(ArtifactStateUpdate)(input));
      },
    },
  ];
}
