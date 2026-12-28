import { Schema } from "effect";
import { expect, it } from "vitest";
import { MergeReadiness, MergeReadinessResult } from "../../../src/contracts/worktrees/auto-merge";
import { createSessionWorktreeOperations } from "../../../src/domain/worktrees/cake-session-worktree-operations";
import { createCakeWorktreeOperations } from "../../../src/domain/worktrees/cake-worktree-operations";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";

it.each([
  { eligible: true as const },
  { eligible: false as const, reason: "New input invalidated merge readiness" },
])("returns typed readiness receipts with explanations: %j", async (result) => {
  const registry = new CakeOperationRegistry(
    createCakeWorktreeOperations({
      reportReadiness: async () => result,
      proposeSquashMessage: async () => undefined,
    }),
  );
  const response = await registry.invoke(
    {
      command: "worktrees.reportReadiness",
      input: {
        readyToMerge: true,
        taskCompleted: true,
        validationPassed: true,
        validatedCommit: "a".repeat(40),
      },
    },
    { signal: new AbortController().signal, toolCallId: "readiness", runtime: {} },
  );
  expect(response.structuredContent).toEqual({ command: "worktrees.reportReadiness", result });
  expect(JSON.parse(response.text)).toEqual(result);
});

it("requires an explanation for ineligible readiness in the output contract", () => {
  expect(Schema.is(MergeReadinessResult)({ eligible: false })).toBe(false);
});

it("accepts readiness without a commit and only well-formed commit assertions", () => {
  const base = { readyToMerge: true, taskCompleted: true, validationPassed: true };
  const valid = Schema.is(MergeReadiness);
  expect(valid(base)).toBe(true);
  expect(valid({ ...base, validatedCommit: "2c77633c" })).toBe(true);
  expect(valid({ ...base, validatedCommit: "A".repeat(40) })).toBe(true);
  expect(valid({ ...base, validatedCommit: "2c77" })).toBe(false);
  expect(valid({ ...base, validatedCommit: "HEAD" })).toBe(false);
});

it("refuses a rebase that names another session before it reaches a worktree", async () => {
  const registry = new CakeOperationRegistry(
    createSessionWorktreeOperations(() => {
      throw new Error("The rebase must not run");
    }),
  );
  await expect(
    registry.invoke(
      { command: "worktrees.rebase", input: { sessionId: "another-session" } },
      { signal: new AbortController().signal, toolCallId: "rebase", runtime: {} },
    ),
  ).rejects.toThrow("Invalid worktrees.rebase input");
});
