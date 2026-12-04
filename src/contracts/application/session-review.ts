import { Schema } from "effect";

export const SessionReviewScope = Schema.Literals(["branch", "tree"]);
export type SessionReviewScope = typeof SessionReviewScope.Type;

export const SessionReviewInput = Schema.Struct({
  sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)).annotate({
    description: "Exact ID of a non-resolved Project Session. No aliases or implicit target.",
  }),
  scope: SessionReviewScope,
});
export interface SessionReviewInput extends Schema.Schema.Type<typeof SessionReviewInput> {}

export const sessionReviewHelp = {
  topic: "sessions",
  summary: "Open Semantic Review for a Project Session in the invoking Cake window.",
  guidance: [
    "Use the exact Project Session ID from sessions.list. Branch compares committed changes against the comparison base; tree reviews recorded contributions from the target and its descendants.",
    "Requires the user-owned Settings → Agent session navigation permission for this window. Does not select the target conversation or open its Changes panel.",
    "Starts a separate, tool-free Review Chat on the target session's model, with a summary request, bounded commit/file/patch context and, for tree reviews, recent family transcript excerpts. It does not message the target session; only the user's explicit Send to Parent session action can submit tree review output.",
  ],
  examples: [{ input: { sessionId: "target-session-id", scope: "tree" } }],
  result:
    "Returns {ok:true,command:'sessions.review',opened:{sessionId,workspacePath,scope}} only when Semantic Review opens, or {ok:false,command:'sessions.review',error}. No review content in the receipt.",
};

export const sessionReviewMenuItems = [
  { label: "Review branch", action: "review-branch" },
  { label: "Review session tree", action: "review-tree" },
] as const;
