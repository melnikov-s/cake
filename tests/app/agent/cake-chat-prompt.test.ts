import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import reports from "../../../docs/agent/reports.md?raw";
import { windowControlDefinitions } from "../../../src/contracts/application/window-control-definitions";
import { chatMemoryInstructions } from "../../../src/contracts/cake-chats/chat-memory-prompt";
import {
  PROJECT_TODO_LINK_GUIDANCE,
  ProjectTodoListInput,
} from "../../../src/contracts/projects/project-todos";
import {
  projectChatAutoMergePrompt,
  voiceAutoMergePrompt,
} from "../../../src/domain/worktrees/autoMergeHandoff";
import { defaultProjectSettings } from "../../../src/contracts/application/application-data";
import { projectRecord } from "../renderer/fixtures/catalog-fixtures";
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

  it("states inbox zero once, early, and closes without asking", () => {
    expect(prompt.match(/zero open to-dos and zero open delegated sessions/g)).toHaveLength(1);
    expect(prompt.indexOf("zero open to-dos")).toBeLessThan(200);
    expect(prompt).toContain("Closing is the default. When in doubt, close and say so");
    expect(prompt).toContain("Never ask or propose to close");
    for (const limit of [
      "Ask only before giving up uncommitted or unmerged work",
      "Never close User Sessions, Side Chats or what the user chose to keep",
      "Never merge without authorization",
    ])
      expect(prompt).toContain(limit);
    // Texts that reach the same agent must not make it ask first.
    const memory = chatMemoryInstructions("Project Chat");
    for (const text of [prompt, memory, reports, PROJECT_TODO_LINK_GUIDANCE])
      expect(text).not.toMatch(
        /only when the user agrees|From time to time|resolv\w+ without authorization|merge\/resolve approval|never authorize resol/i,
      );
  });

  it("requires a next step for every open delegated session", () => {
    expect(prompt).toContain(
      "A delegated session left open must be working, waiting on a named event that will wake you, or in Needs attention before the turn ends.",
    );
    expect(prompt).toContain("unsolicited polling/wakes");
  });

  it("requires a reply for every review that Project Chat owes", () => {
    const guidance = JSON.stringify(windowControlDefinitions["sessions.create"].discovery);
    for (const text of [guidance, reports, projectChatAutoMergePrompt(undefined)])
      expect(text).toMatch(/resultDelivery(: \\?"reply\\?"| must be reply)/);
    expect(`${guidance}${reports}`).not.toMatch(/reply or notification|or notification for/i);
  });

  it("says in voice mode too when finished work merges by itself, and when it does not", () => {
    const project = projectRecord({ path: "/project", name: "Project" });
    const byPullRequest = projectRecord({
      path: "/project",
      name: "Project",
      settings: { ...defaultProjectSettings(), worktreeLanding: "pull-request" },
    });
    for (const closed of [undefined, { ...project, autoMergeEnabled: false }, byPullRequest])
      expect(voiceAutoMergePrompt(closed)).toMatch(/^Auto-merge unavailable: /);
    expect(voiceAutoMergePrompt({ ...project, autoMergeEnabled: true })).toContain(
      "Do not manually merge, resolve, or push; declare validated readiness for Cake",
    );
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
    expect(generated).toContain("Only progress and coordination left");
    expect(generated).toContain("messages.no-result {}");
    expect(generated).toContain("Never add results on other subjects");
    expect(generated).toContain("only when a brief can't carry what is needed");
    expect(generated).not.toMatch(/explicit request|notification by default/);
  });

  it("leaves the offers by voice out of Project Chat's prompt, which has another for voice mode", () => {
    expect(prompt).not.toContain("## Needs you in voice mode");
  });

  it("tells global Cake Chat how to offer and hand over Needs you items by voice", () => {
    const generated = coordinatorSystemPrompt("", "/docs", "", true);
    const [, section = ""] = /## Needs you in voice mode\n([\s\S]*?)\n## /.exec(generated) ?? [];
    expect(section).toContain("Only while the response mode is voice");
    // Switching subjects: an offer names the item and leaves it pending.
    expect(section).toContain("The export review is also back. Want to go through it?");
    expect(section).toContain('An offer, "later" or no answer delivers nothing');
    // Handing over: only what was delivered or decided is cleared, and work stays open.
    expect(section).toContain("playback was not cut off before the finding");
    expect(section).toContain("a decision when they have made it");
    expect(section).toContain("set remainingWork in the same call");
    // Returning to the earlier subject.
    expect(section).toContain("Back to search: you were choosing between two layouts.");
    // The calls that it names must work as written.
    const [, listInput = ""] = /todos\.list (\{.*?\})/.exec(section) ?? [];
    expect(
      Schema.decodeUnknownSync(ProjectTodoListInput)(
        JSON.parse(listInput.replace(/(\w+):/g, '"$1":')),
      ),
    ).toEqual({ category: "attention" });
    // The rule against unrelated results must allow the offer.
    expect(section).toContain("An offer is the one exception to answering only what they ask");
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
