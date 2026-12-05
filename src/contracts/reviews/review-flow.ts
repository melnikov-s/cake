export const reviewFlowMaterialHeader = "Change flow links (v1)\n";
export const initialReviewQuestion =
  "Summarize the change and identify the most important tradeoffs to inspect.";
export const reviewFlowHeading = "### Change flow";

export const reviewOverviewInstructions = `In the opening answer, explain the most important effect of the patch. If one sentence is just as clear as a flow, use only that sentence. For a trivial edit, state what changed and stop. Do not list edits or invent tradeoffs. Mention at most one distinct, evidence-backed review check if it adds value.`;

export const reviewFlowInstructions = `Use a flow only when a decision, handoff, or sequence is easier to follow with links to specific changes. Show one relationship, not an inventory: use 2–3 steps for a small change (one decision and its outcomes); go up to 6 only for an essential longer handoff. Fold defaults, retained choices, or what happens on returning to the original mode into the outcome labels, not extra nodes. Put any separate change in a short sentence after the flow.

Start a flow with exactly this Markdown shape:
${reviewFlowHeading}
- [Decision or triggering behavior](#review/path#symbol)
  - **Condition or handoff** → [Observable result](#review/path#symbol)
  - **Other condition** → [Other observable result](#review/path#symbol)

One root only: exactly one unindented bullet. Indent children by two spaces per level. Every bullet ends at its link's closing parenthesis, with no inline explanation. Use short plain-language labels, not code expressions. Copy exact targets from “Change flow links” and check each claim against the before/after code in Patches. Do not infer behavior from imports or include supporting files for completeness. Stop after the block, or leave a blank line before a short non-redundant note.`;
