import { describe, expect, it } from "vitest";
import { initialReviewQuestion } from "../../../src/contracts/reviews/review-flow";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import {
  reviewChangeFlow,
  reviewPatchMaterial,
  type ReviewFile,
} from "../../../src/renderer/lib/semantic-review";

const file = (path: string, symbol: string, diff = "+export const result = 1"): ReviewFile => ({
  key: path,
  path,
  branch: "review",
  status: "M",
  additions: 1,
  deletions: 1,
  diff,
  note: "",
  rationale: "",
  symbols: [
    {
      name: symbol,
      kind: "function",
      before: "old",
      after: "new",
      group: "Changed implementations",
      summary: "",
    },
  ],
});
const first = file("src/view.ts", "View");
const second = file("src/state.ts", "choose");
const files = [first, second];
const { links } = reviewPatchMaterial(files);
const answer = `### Change flow
- [Pick disclosure by search state](#review/src/state.ts#choose)
  - **When searching** → [Show matches with their ancestors](#review/src/view.ts#View)
  - **Otherwise** → [Honor saved disclosure](#review/src/state.ts#choose)

Inspect selection next.`;

const message = (
  role: "user" | "assistant",
  text: string,
  status: "streaming" | "complete" | "error" = "complete",
): UiPart => ({
  kind: "text",
  id: `${role}-${text}`,
  role,
  status,
  text,
});
const question = message("user", initialReviewQuestion);
const flow = (text: string) =>
  reviewChangeFlow([question, message("assistant", text)], files, links);

describe("semantic review change flow", () => {
  it("preserves labeled branches and resolves every step to a changed declaration", () => {
    const tree = flow(answer);
    expect(tree?.commentary).toBe("Inspect selection next.");
    expect(tree?.step).toMatchObject({
      file: second,
      symbol: "choose",
      children: [
        {
          via: "When searching",
          label: "Show matches with their ancestors",
          file: first,
          symbol: "View",
        },
        { via: "Otherwise", label: "Honor saved disclosure", file: second, symbol: "choose" },
      ],
    });
  });

  it.each([
    "Copy only. No runtime change.",
    "### Change flow\n- [Only one step](#review/src/view.ts#View)",
    answer.replace("#review/src/view.ts#View", "#review/src/view.ts"),
    answer.replace("#review/src/view.ts#View", "#review/src/view.ts#Unchanged"),
    answer.replace("#review/src/view.ts#View", "#review/src/unmodified.ts#View"),
    answer.replace("  - **Otherwise** → ", "- "),
    answer.replace("#review/src/view.ts#View)", "#review/src/view.ts#View) shows the matches."),
    answer.replace("**Otherwise** → ", ""),
    answer.replace("  - **When searching**", "    - **When searching**"),
  ])("omits prose-only or invalid flows (%s)", (text) => {
    expect(flow(text)).toBeUndefined();
  });

  it("does not borrow a later answer or show a streaming or failed answer", () => {
    const later = message("user", "Show me a flow");
    expect(
      reviewChangeFlow(
        [question, message("assistant", "Prose"), later, message("assistant", answer)],
        files,
        links,
      ),
    ).toBeUndefined();
    expect(
      reviewChangeFlow([question, message("assistant", answer, "streaming")], files, links),
    ).toBeUndefined();
    expect(
      reviewChangeFlow([question, message("assistant", answer, "error")], files, links),
    ).toBeUndefined();
    expect(reviewChangeFlow([later, message("assistant", answer)], files, links)).toBeUndefined();
  });

  it("omits cached legacy output and model references not in the submitted material", () => {
    expect(reviewChangeFlow([question, message("assistant", answer)], files, [])).toBeUndefined();
    const oversized = file("src/state.ts", "choose", "x".repeat(150_001));
    const bounded = reviewPatchMaterial([first, oversized]);
    expect(bounded.links).toEqual(["#review/src/view.ts#View"]);
    expect(
      reviewChangeFlow([question, message("assistant", answer)], [first, oversized], bounded.links),
    ).toBeUndefined();
  });
});
