import { Schema } from "effect";

/** An ephemeral read-only projection, never a second transcript or prompt authority. */
export interface ContextInspectionNode {
  readonly id: string;
  readonly title: string;
  readonly text?: string;
  readonly source?: string;
  readonly kind?: "summary" | "original";
  /** Summary-tree layers above originals, not UI nesting or model-call count. Originals are depth 0. */
  readonly children?: readonly ContextInspectionNode[];
  /** The integration's size for this and its children. Otherwise it is estimated from the text. */
  readonly tokens?: number;
  /** `false` for what the agent could load but does not have. It is in no total. */
  readonly loaded?: false;
  /** Persisted outcome of a memory summary, when known. */
  readonly detail?: {
    readonly entryId?: string;
    readonly offset?: number;
  };
}

export const ContextInspectionNode: Schema.Codec<ContextInspectionNode> = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  text: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.Literals(["summary", "original"])),
  children: Schema.optionalKey(Schema.Array(Schema.suspend(() => ContextInspectionNode))),
  tokens: Schema.optionalKey(Schema.Number),
  loaded: Schema.optionalKey(Schema.Literal(false)),
  detail: Schema.optionalKey(
    Schema.Struct({
      entryId: Schema.optionalKey(Schema.String),
      offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    }),
  ),
});

export const ContextInspection = Schema.Struct({
  sources: Schema.Array(ContextInspectionNode),
  /** The integration's total for everything that is loaded. */
  tokens: Schema.optionalKey(Schema.Number),
  /** How the sizes were found, or what is missing. */
  notice: Schema.optionalKey(Schema.String),
  /** Why there are no sources. */
  unavailable: Schema.optionalKey(Schema.String),
});
export interface ContextInspection extends Schema.Schema.Type<typeof ContextInspection> {}
export const decodeContextInspection = Schema.decodeUnknownSync(ContextInspection);
