export const reviewFlowMaterialHeader = "Change flow links (v1)\n";
export const initialReviewQuestion =
  "Summarize the change and identify the most important tradeoffs to inspect.";
export const reviewFlowHeading = "### Change flow";

export const reviewFlowInstructions = `In the opening answer, describe what the patch changes for a reviewer. If a decision, handoff, or sequence makes the change easier to understand, start the answer with this Markdown block:
${reviewFlowHeading}
- [Behavior or decision](#review/path#symbol)
  - **Condition or handoff** → [Result](#review/path#symbol)

Use 2–6 steps, one root, two spaces per nesting level and a short, meaningful label on every edge. Copy exact targets from “Change flow links” for every step. Verify each claim and relationship against the corresponding before/after code in Patches. Describe changed runtime behavior; name components or subsystem boundaries where that helps. Do not build a file map, infer behavior from imports, or include supporting docs, tests or tooling for completeness. If the evidence is insufficient, the change is trivial, or prose is just as clear, omit the block and answer briefly in prose. After the block, use a blank line before any tradeoff or follow-up; do not repeat the flow in prose.`;
