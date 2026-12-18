import { describe, expect, expectTypeOf, it } from "vitest";
import type { AgentRuntime, LocalPiRuntime } from "../../../src/contracts/agent-runtime";
import type {
  CloudAgentProvider,
  ProviderCheckpoint,
  ProviderFrame,
  ProviderSession,
} from "../../../src/contracts/cloud-agent";
import { planProviderFrame } from "../../../src/control-plane/coordinator/provider-sync";
import { bindLocalPi } from "../../../src/adapters/local-pi/local-pi";

const current: ProviderCheckpoint = {
  scope: {
    providerId: "cloud",
    accountId: "viewer",
    providerProjectId: "team/repo",
    sessionId: "shared",
    accessRevision: "members-v1",
  },
  sequence: 17,
  cursor: "opaque-A",
};
const next = { ...current, sequence: 18, cursor: "opaque-B" };
const change = {
  kind: "change",
  eventId: "event-18",
  previousCursor: current.cursor,
  checkpoint: next,
  update: {
    kind: "message",
    message: {
      messageId: "m1",
      turnId: "t1",
      author: { id: "another-member", kind: "person" },
      text: "Hello",
    },
  },
} as const satisfies ProviderFrame;

describe("provider-owned session contract", () => {
  it("routes by authority without inheriting the local queue, lifecycle or recovery", () => {
    type Runtime = AgentRuntime<unknown, unknown>;
    type Connected = Exclude<
      Awaited<ReturnType<CloudAgentProvider["open"]>>,
      { kind: "access-denied" }
    >;
    expectTypeOf<Connected>().toExtend<Runtime>();
    expectTypeOf<Connected>().toExtend<ProviderSession>();
    expectTypeOf<Connected>().not.toExtend<LocalPiRuntime<unknown, unknown>>();
    expectTypeOf<ReturnType<typeof bindLocalPi>["authority"]>().toEqualTypeOf<"pi">();
    expectTypeOf<
      Extract<
        keyof Connected,
        "enqueue" | "abort" | "inspect" | "resume" | "recordConsumption" | "observe"
      >
    >().toBeNever();
    expectTypeOf<Parameters<Connected["cancel"]>>().toEqualTypeOf<[string, AbortSignal]>();
    expectTypeOf<Parameters<Connected["submit"]>[0]>().toEqualTypeOf<{
      readonly idempotencyKey: string;
      readonly text: string;
    }>();
    expectTypeOf<Parameters<CloudAgentProvider["open"]>[0]["target"]>().toEqualTypeOf<
      | { readonly kind: "create"; readonly idempotencyKey: string }
      | { readonly kind: "attach"; readonly sessionId: string }
    >();
  });

  it("plans one atomic update, allowing replay before commit but not after it", () => {
    const planned = planProviderFrame(current, change);
    expect(planned).toEqual({ kind: "commit", change });
    expect(planProviderFrame(current, change)).toEqual(planned);
    expect(planProviderFrame(next, change)).toEqual({ kind: "duplicate" });
    expect(planProviderFrame({ ...next, sequence: 20, cursor: "later" }, change)).toEqual({
      kind: "duplicate",
    });
    expect(planProviderFrame(current, { kind: "caught-up", checkpoint: next })).toEqual({
      kind: "resnapshot",
    });
    expect(planProviderFrame(next, { kind: "caught-up", checkpoint: next })).toEqual({
      kind: "live",
    });
  });

  it("requires a fresh snapshot on gaps, cursor conflicts and expiry", () => {
    const frames: ProviderFrame[] = [
      { ...change, previousCursor: "wrong" },
      { ...change, checkpoint: { ...next, sequence: 19 } },
      { ...change, checkpoint: { ...next, sequence: 17 } },
      { ...change, checkpoint: { ...next, cursor: current.cursor } },
      { kind: "cursor-expired" },
    ];
    for (const frame of frames)
      expect(planProviderFrame(current, frame)).toEqual({ kind: "resnapshot" });
  });

  it("rejects changes and catch-up from another scope even with matching cursors", () => {
    for (const key of Object.keys(current.scope)) {
      const scope = { ...current.scope, [key]: "different" };
      expect(planProviderFrame(current, { ...change, checkpoint: { ...next, scope } })).toEqual({
        kind: "reauthorize",
      });
      expect(
        planProviderFrame(current, { kind: "caught-up", checkpoint: { ...current, scope } }),
      ).toEqual({ kind: "reauthorize" });
    }
    expect(planProviderFrame(current, { kind: "access-changed" })).toEqual({ kind: "reauthorize" });
    expect(planProviderFrame(current, { kind: "access-denied" })).toEqual({ kind: "purge" });
  });
});
