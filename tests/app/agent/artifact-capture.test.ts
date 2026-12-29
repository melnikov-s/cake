import { describe, expect, it, vi } from "vitest";
import type { CakeArtifactV1 } from "../../../src/contracts/artifacts/artifact-contract";
import type { CakeArtifactOperationOptions } from "../../../src/contracts/artifacts/artifact-agent-control";
import { decodeArtifactLineageId } from "../../../src/contracts/artifacts/artifact-lineage";
import { createCakeArtifactOperations } from "../../../src/domain/artifacts/cake-artifact-operations";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";

const id = "floor-plan";
const common = {
  protocol: "cake.artifact/v1",
  id,
  sessionId: "session",
  revision: 2,
  fallback: { markdown: "Plan" },
} as const;
const browser = { digest: "b".repeat(64) };
const widget: CakeArtifactV1 = {
  ...common,
  kind: "widget",
  payload: { language: "html", source: "<canvas>", browser, brief: "Plan" },
};
const notes: CakeArtifactV1 = { ...common, kind: "markdown", payload: { markdown: "Plan" } };

function fixture(artifact: CakeArtifactV1, state: { version: number; value: null | string[] }) {
  const captureWidgetInstance = vi.fn<
    NonNullable<CakeArtifactOperationOptions["captureWidgetInstance"]>
  >(async () => ({ mimeType: "image/png", data: "cG5n" }));
  const resolveArtifact = vi.fn(async () => ({
    record: { artifact, digest: "a".repeat(64) },
    metadata: { exactRef: `cake://artifact/${id}@r2` },
  }));
  const registry = new CakeOperationRegistry(
    createCakeArtifactOperations(undefined, {
      persistArtifact: vi.fn(),
      // SAFETY: the operation reads only the artifact and its exact reference.
      resolveArtifact: resolveArtifact as never,
      readArtifactState: async () => ({ lineageId: decodeArtifactLineageId(id), ...state }),
      captureWidgetInstance,
    }),
  );
  const capture = (input: { reference: string; viewport?: { width: number; height: number } }) =>
    registry.invoke(
      { command: "artifacts.capture", input },
      {
        signal: new AbortController().signal,
        toolCallId: "look",
        runtime: { sessionId: "session" },
      },
    );
  return { capture, captureWidgetInstance, resolveArtifact };
}

describe("artifacts.capture", () => {
  it("draws the linked widget with its current saved state", async () => {
    const f = fixture(widget, { version: 7, value: ["pencil"] });
    const viewport = { width: 820, height: 1180 };
    const result = await f.capture({ reference: id, viewport });
    // Resolving is what checks that the calling session may use this artifact.
    expect(f.resolveArtifact).toHaveBeenCalledWith(`cake://artifact/${id}`);
    expect(f.captureWidgetInstance).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session",
        browser,
        initialState: ["pencil"],
        viewport,
      }),
    );
    expect(result.json).toEqual({
      exactRef: `cake://artifact/${id}@r2`,
      stateVersion: 7,
      viewport,
    });
    expect(result.content).toContainEqual({ type: "image", mimeType: "image/png", data: "cG5n" });
  });

  it("leaves a widget without saved state its own start, at the size of an iPad", async () => {
    const f = fixture(widget, { version: 0, value: null });
    await f.capture({ reference: id });
    const [input] = f.captureWidgetInstance.mock.calls[0]!;
    expect(input).not.toHaveProperty("initialState");
    expect(input.viewport).toEqual({ width: 1180, height: 820 });
  });

  it("refuses what has no state, and sizes that no device has", async () => {
    const f = fixture(notes, { version: 0, value: null });
    await expect(f.capture({ reference: id })).rejects.toThrow("artifacts.resolve-reference");
    await expect(
      f.capture({ reference: id, viewport: { width: 9_000, height: 9_000 } }),
    ).rejects.toThrow();
    expect(f.captureWidgetInstance).not.toHaveBeenCalled();
  });
});
