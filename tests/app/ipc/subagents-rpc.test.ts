import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  ResolvedAgentModel,
  SubagentActivity,
  SubagentMetadata,
  SubagentHandleId,
  SubagentWorkerTarget,
} from "../../../src/contracts/subagents/subagent-data";

const handleId = "00000000-0000-4000-8000-000000000001";
const resolvedModel = {
  requested: "current" as const,
  source: "current" as const,
  provider: "openai-codex",
  modelId: "gpt-5.6-sol",
  thinkingLevel: "high" as const,
  fallbacks: [],
};
const activity = {
  resolved: false,
  parentSessionId: "parent",
  anchorPartId: "tool-call",
  handleId,
  revision: 1,
  task: "Audit the boundary",
  status: "running" as const,
  resolvedModel,
  fastMode: false,
  streaming: true,
  parts: [],
};

describe("Subagent Effect RPC contract", () => {
  it("separates metadata from explicitly addressed worker history", () => {
    expect(Schema.decodeUnknownSync(SubagentHandleId)(handleId)).toBe(handleId);
    expect(Schema.decodeUnknownSync(ResolvedAgentModel)(resolvedModel)).toEqual(resolvedModel);
    expect(Schema.decodeUnknownSync(SubagentActivity)(activity)).toEqual(activity);
    const metadata = Schema.decodeUnknownSync(SubagentMetadata)({ ...activity, released: false });
    expect(metadata).toMatchObject({
      parentSessionId: "parent",
      handleId,
      task: "Audit the boundary",
      status: "running",
      released: false,
    });
    expect(metadata).not.toHaveProperty("parts");
    expect(metadata).not.toHaveProperty("privateSessionId");
    expect(
      Schema.decodeUnknownSync(SubagentWorkerTarget)({
        parentSessionId: "parent",
        handleId,
      }),
    ).toEqual({ parentSessionId: "parent", handleId });
  });

  it("rejects malformed handles and statuses", () => {
    expect(() => Schema.decodeUnknownSync(SubagentHandleId)("private-session-id")).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(SubagentActivity)({ ...activity, status: "released" }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(SubagentWorkerTarget)({
        parentSessionId: "parent",
        handleId: "private-session-id",
      }),
    ).toThrow();
  });
});
