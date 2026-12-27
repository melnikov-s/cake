import { Schema } from "effect";
import { expect, it } from "vitest";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";

it("retains structured canonical data for code independently of compact agent presentation", async () => {
  const sessionId = "01957936-0000-7000-8000-0001f80c961e";
  const data = {
    sessions: [{ sessionId, title: "A session" }],
    total: 1,
  };
  const registry = new CakeOperationRegistry(
    [
      {
        command: "sessions.fixture",
        topic: "sessions",
        summary: "Fixture",
        inputSchema: Schema.Struct({}),
        examples: [],
        result: "Session data",
        execute: async () => data,
      },
    ],
    { expandIds: async (_command, input) => input },
  );
  const result = await registry.invoke(
    { command: "sessions.fixture" },
    { signal: new AbortController().signal, toolCallId: "programmatic", runtime: {} },
  );
  // This operation has no output-schema opt-in; code must still receive data, not agent text.
  expect(result.json).toEqual(data);
  expect(result.structuredContent).toEqual({ command: "sessions.fixture", result: data });
  expect(result.text).toContain("f80c961e");
  expect(result.text).not.toContain(sessionId);
  expect(JSON.parse(JSON.stringify(result.json))).toEqual(data);
});
