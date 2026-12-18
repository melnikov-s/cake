import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { childSessionStartup } from "../../../src/domain/session-families/childSessionStartup";
import { BoardAppendInput } from "../../../src/contracts/artifacts/message-board";
import {
  ResultDelivery,
  resultDeliveryBehavior,
} from "../../../src/contracts/conversations/result-delivery";
import basics from "../../../docs/agent/family-startup.md?raw";

const launch = {
  familyId: "family-unique",
  childSessionId: "00000000-0000-4000-8000-123456789abc",
  parentSessionId: "10000000-0000-4000-8000-123456789abc",
  rootSessionId: "20000000-0000-4000-8000-123456789abc",
  workingDirectory: "/worktrees/child with spaces",
  resultDelivery: "reply" as const,
  assignmentReceipt: { boardId: "family-board", sequence: 42 },
  assignmentTopic: "child-00000000-0000-4000-8000-123456789abc",
  assignment: {
    description: "Unique task title",
    body: "Task body\n{{parentSessionId}}\n尾🙂  \n",
  },
};

describe("self-contained child startup", () => {
  it("supplies authoritative basics and the exact inline task once without preliminary discovery", () => {
    const output = childSessionStartup(launch);
    expect(output.split(basics.trim())).toHaveLength(2);
    expect(output.split(launch.assignment.description)).toHaveLength(2);
    expect(output.split(launch.assignment.body)).toHaveLength(2);
    expect(
      output.endsWith(`Description: ${launch.assignment.description}\n\n${launch.assignment.body}`),
    ).toBe(true);
  });

  it("uses one valid addressed call and leaves identity to the authenticated binding", () => {
    const output = childSessionStartup(launch);
    const example = /boards.append (.+)/.exec(output)?.[1];
    const post = Schema.decodeUnknownSync(Schema.fromJsonString(BoardAppendInput))(example);
    expect(post).toMatchObject({ event: "completion", resultKind: "ready", audience: ["parent"] });
    expect(output).toContain("event blocker");
    expect(output).toContain("Assignment #42");
    expect(output).not.toContain(launch.parentSessionId);
    expect(output).not.toContain(launch.childSessionId);
    expect(output.length - launch.assignment.body.length).toBeLessThan(750);
  });

  it.each(ResultDelivery.literals)("renders only the effective %s completion behavior", (mode) => {
    const output = childSessionStartup({ ...launch, resultDelivery: mode });
    expect(output).toContain(`resultDelivery: ${mode}`);
    expect(output).toContain(resultDeliveryBehavior[mode]);
    for (const other of ResultDelivery.literals.filter((value) => value !== mode))
      expect(output).not.toContain(resultDeliveryBehavior[other]);
  });

  it("binds the persisted sequence without exposing the board identity", () => {
    const output = childSessionStartup({
      ...launch,
      assignmentReceipt: { boardId: "other-board", sequence: 9 },
    });
    expect(output).toContain("Assignment #9");
    expect(output).not.toContain("other-board");
  });
});
