import { describe, expect, it } from "vitest";
import reports from "../../../docs/agent/reports.md?raw";
import { windowControlDefinitions } from "../../../src/contracts/application/window-control-definitions";
import { projectChatAutoMergePrompt } from "../../../src/domain/worktrees/autoMergeHandoff";
import { coordinatorSystemPrompt } from "../../../src/services/agent/runtime/coordinator-system-prompt";
import { worktreeSystemPrompt } from "../../../src/services/agent/runtime/worktree-system-prompt";
import mergeLanding from "../../../src/services/agent/runtime/prompts/worktree-landing-merge.md?raw";
import pullRequestLanding from "../../../src/services/agent/runtime/prompts/worktree-landing-pull-request.md?raw";
const prompt = coordinatorSystemPrompt("", "/cake/docs");

describe("compact Cake Chat guidance", () => {
  it("includes coordinator stewardship in the permanent chat prompt", () => {
    for (const section of ["## Cake Chat", "## Execution stewardship"]) {
      expect(prompt).toContain(section);
    }
    expect(prompt).not.toContain("## Deliver and revise");
  });

  it("requires a next step for every open delegated session", () => {
    expect(prompt).toContain(
      "Every open delegated session must be working, waiting on a named event that will wake you, or in Needs attention. Before ending a turn that handles a result, put that session in one of these states.",
    );
    expect(prompt).toContain("merging/resolving without authorization");
    expect(prompt).toContain("unsolicited polling/wakes");
  });

  it("requires a reply for every review that Project Chat owes", () => {
    const guidance = JSON.stringify(windowControlDefinitions["sessions.create"].discovery);
    for (const text of [guidance, reports, projectChatAutoMergePrompt(undefined)])
      expect(text).toMatch(/resultDelivery(: \\?"reply\\?"| must be reply)/);
    expect(`${guidance}${reports}`).not.toMatch(/reply or notification|or notification for/i);
  });

  it("applies global execution policy only to Global Cake Chat", () => {
    expect(coordinatorSystemPrompt("", "/docs", "", true)).toContain(
      "authorized non-project edits",
    );
    expect(coordinatorSystemPrompt("", "/docs")).toContain("Project Chat stays read-only");
  });

  it.each([
    ["Project Chat", prompt],
    ["global Cake Chat", coordinatorSystemPrompt("", "/docs", "", true)],
  ])("tells %s how to judge between a lookup here and a fresh subagent", (_, generated) => {
    expect(generated).toContain(
      "one or two quick steps (rounds of tool calls) are usually cheaper",
    );
    expect(generated).toContain("finish it if the end is near, otherwise hand off the rest");
    expect(generated).toContain("never run checks, builds, tests or measurements here");
    expect(generated).toContain("subagents.start, without being asked");
    expect(generated).toContain("Whenever something from the past might matter: memory.recall");
    expect(generated).toContain('User waiting: continuation "resume"');
    expect(generated).toContain("Check the answer, then handle it as a background result");
    expect(generated).toContain(
      "messages.show-result {todoId} or {topicId}, then write the answer once",
    );
    expect(generated).toContain("Never add results on other subjects");
    expect(generated).toContain("only when a brief can't carry what is needed");
    expect(generated).not.toMatch(/explicit request|notification by default/);
  });

  it("links the task guide and carries no summarizer rules", () => {
    expect(prompt).toContain("/cake/docs/index.md");
    expect(prompt).not.toContain("Compaction:");
  });

  it.each([
    ["Project Chat", prompt],
    ["global Cake Chat", coordinatorSystemPrompt("", "/docs", "", true)],
  ])("gives %s the dormant FYI rule in the generated system prompt", (_, generated) => {
    expect(generated).toContain("FYI is context only");
    expect(generated).toContain(
      "never wakes the recipient and is read only with their next human message",
    );
    expect(generated).toContain("Never use FYI to request action or a response");
    expect(generated).toContain("delivery: prompt for a question or assignment");
    expect(generated).toContain("use resultDelivery: reply when you need a response");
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
