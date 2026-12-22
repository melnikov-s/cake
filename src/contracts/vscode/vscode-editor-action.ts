import { Schema } from "effect";

// The workspace projection reads status without executing an editor script.
export const vscodeEditorActionSchema = Schema.Struct({ type: Schema.Literal("editor.status") });

export type VscodeEditorAction = Schema.Schema.Type<typeof vscodeEditorActionSchema>;
