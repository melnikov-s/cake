import { describe, expect, it } from "vitest";
import {
  operationsSystemPrompt,
  projectInvestigationSystemPrompt,
  readOnlySubagentSystemPrompt,
  subagentSystemPrompt,
} from "../../../src/services/agent/subagent-system-prompt";
import mutationPolicy from "../../../src/services/agent/runtime/prompts/worker-mutations.md?raw";
import investigationOnlyPolicy from "../../../src/services/agent/runtime/prompts/worker-investigation-only.md?raw";

describe("project worker", () => {
  it.each([false, true])("renders only the selected mutation policy (mutations=%s)", (allow) => {
    const text = projectInvestigationSystemPrompt({ allowMutations: allow });
    const [selected, other] = allow
      ? [mutationPolicy, investigationOnlyPolicy]
      : [investigationOnlyPolicy, mutationPolicy];
    expect(text).toContain(selected.trim());
    expect(text).not.toContain(other.trim());
    expect(text).not.toContain("{{");
  });
});

describe("worker prompts by Cake tool access", () => {
  const prompts = (cakeTools?: boolean) => [
    subagentSystemPrompt("Extra.", cakeTools === undefined ? undefined : { cakeTools }),
    operationsSystemPrompt(cakeTools === undefined ? undefined : { cakeTools }),
    projectInvestigationSystemPrompt({
      allowMutations: false,
      ...(cakeTools === undefined ? null : { cakeTools }),
    }),
  ];

  it("keeps message_parent and cake guidance by default", () => {
    expect(prompts()).toEqual(prompts(true));
    for (const text of prompts()) expect(text).toContain("message_parent");
    expect(prompts()[0]).toContain(
      "Handle only the assigned task. Use available tools. message_parent is for substantive blockers/questions, not acknowledgments.",
    );
  });

  it("tells a read-only subagent how to ask, depending on its tools", () => {
    expect(readOnlySubagentSystemPrompt()).toContain("Ask with message_parent");
    const without = readOnlySubagentSystemPrompt({ cakeTools: false });
    expect(without).toContain("Put questions in your final answer");
    expect(without).not.toMatch(/message_parent|\{\{/);
  });

  it("tells only a subagent that can read them about to-dos and saved conversations", () => {
    expect(readOnlySubagentSystemPrompt()).not.toMatch(/to-do|memory|\{\{/);
    const reads = readOnlySubagentSystemPrompt({ projectReads: true });
    expect(reads).toMatch(/to-dos and saved conversations, call cake .*no other project/);
    expect(reads).not.toContain("{{");
  });

  it("omits Cake-hosted tools for a tool-less integration", () => {
    for (const text of prompts(false)) {
      expect(text).not.toMatch(/message_parent|\bcake\b|\{\{/);
      expect(text).toMatch(/blockers\/questions in (the|your) (final )?report/);
    }
    expect(prompts(false)[0]).toContain("Extra.");
  });
});
