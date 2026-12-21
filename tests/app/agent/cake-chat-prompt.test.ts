import { describe, expect, it } from "vitest";
import { coordinatorSystemPrompt } from "../../../src/services/pi-durable/coordinator-system-prompt";
import { durableArchiveRecallInstructions } from "../../../src/services/pi-durable/durable-archive-recall";
import { MEMORY_COMPACTOR_PROMPT } from "../../../src/services/pi-durable/durable-memory-policy";
import { worktreeSystemPrompt } from "../../../src/services/agent/runtime/worktree-system-prompt";
import mergeLanding from "../../../src/services/agent/runtime/prompts/worktree-landing-merge.md?raw";
import pullRequestLanding from "../../../src/services/agent/runtime/prompts/worktree-landing-pull-request.md?raw";
const prompt = coordinatorSystemPrompt("", "/cake/docs");

describe("compact Cake Chat guidance", () => {
  it("selects role sections: coordinator stewardship, never for the companion", () => {
    const companion = coordinatorSystemPrompt("", "/cake/docs", true);
    for (const section of ["## Cake Chat", "## Execution stewardship"]) {
      expect(prompt).toContain(section);
      expect(companion).not.toContain(section);
    }
    expect(prompt).not.toContain("## Deliver and revise");
  });

  it("applies global execution policy only to the non-companion Global Cake Chat", () => {
    const global = coordinatorSystemPrompt("", "/docs", false, "", true);
    expect(global).not.toBe(coordinatorSystemPrompt("", "/docs"));
    expect(coordinatorSystemPrompt("", "/docs", true, "", true)).toBe(
      coordinatorSystemPrompt("", "/docs", true),
    );
  });

  it("links the task guide and carries no summarizer rules", () => {
    expect(prompt).toContain("/cake/docs/index.md");
    expect(prompt).not.toContain(MEMORY_COMPACTOR_PROMPT);
    expect(prompt).not.toContain("Compaction:");
  });

  it.each([
    ["Project Chat", prompt],
    ["global Cake Chat", coordinatorSystemPrompt("", "/docs", false, "", true)],
    ["companion", coordinatorSystemPrompt("", "/docs", true)],
  ])("gives %s the dormant FYI rule in the generated system prompt", (_, generated) => {
    expect(generated).toContain("FYI is context only");
    expect(generated).toContain(
      "never wakes the recipient and is read only with their next human message",
    );
    expect(generated).toContain("Never use FYI to request action or a response");
    expect(generated).toContain("delivery: prompt for a question or assignment");
    expect(generated).toContain("use resultDelivery: reply when you need a response");
  });

  it("scopes recall instructions to the exact conversation reference", () => {
    expect(durableArchiveRecallInstructions("test-chat")).toMatch(
      /^\n<original-conversation reference="cake:\/\/session\/test-chat">\n[\s\S]+\n<\/original-conversation>$/,
    );
  });

  it("preserves user instructions verbatim", () => {
    const custom = "User-owned instructions.\n  Keep spacing. <custom>".repeat(1000);
    expect(coordinatorSystemPrompt(custom, "/cake/docs")).toBe(
      prompt.replace("<cake-chat-instructions>\n\n", `<cake-chat-instructions>\n${custom}\n`),
    );
  });
});

it.each([
  ["merge", mergeLanding, pullRequestLanding],
  ["pull-request", pullRequestLanding, mergeLanding],
] as const)("renders isolated paths with the %s landing template", (mode, selected, other) => {
  const prompt = worktreeSystemPrompt(
    { worktreePath: "/trees/change", mainCheckoutPath: "/project", branch: "agent/change" },
    mode,
  );
  for (const value of ["/trees/change", "/project", "agent/change", selected.trim()])
    expect(prompt).toContain(value);
  expect(prompt).not.toContain(other.trim());
  expect(prompt).not.toContain("{{");
});

it("omits worktrees.* landing for an agent without Cake tools", () => {
  const prompt = worktreeSystemPrompt(
    { worktreePath: "/trees/change", mainCheckoutPath: "/project", branch: "agent/change" },
    undefined,
  );
  expect(prompt).toContain("/trees/change");
  expect(prompt).not.toMatch(/worktrees\.|\{\{/);
});
