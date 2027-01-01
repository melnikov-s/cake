/** @vitest-environment jsdom */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { cleanup, render, waitFor } from "@testing-library/react";
import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { CakeArtifactV1 } from "../../../src/contracts/artifacts/artifact-contract";
import { decodeArtifactLineageId } from "../../../src/contracts/artifacts/artifact-lineage";
import type {
  ArtifactState,
  ArtifactStateSince,
  ArtifactStateUpdate,
} from "../../../src/contracts/artifacts/artifact-state";
import type { JsonValue } from "../../../src/contracts/serialization/json-contract";
import * as artifactState from "../../../src/domain/artifacts/artifactState";
import * as workflows from "../../../src/domain/artifacts/artifactWorkflows";
import { ArtifactRpc } from "../../../src/ipc/protocol/ArtifactRpc";
import { ClientError, type Client } from "../../../src/renderer/client/Client";
import { ArtifactHost } from "../../../src/renderer/components/artifact-host";
import { makeArtifactStorageLive } from "../../../src/services/storage/ArtifactStorageLive";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeClientEvents } from "../../helpers/fakes/clientEvents";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";
import { artifactObserverWorkflowEvents } from "./artifact-observer-workflow-events";
import { runningWidgets } from "./fixtures/running-widgets";
import { createRendererStoreFixture } from "./renderer-store-fixture";

// An HTML widget needs no bundling, and the bundler does not load beside jsdom.
vi.mock("esbuild", () => ({ build: vi.fn() }));

const lineageId = decodeArtifactLineageId("board");
const source = "<p>Board</p>";
const artifact: CakeArtifactV1 = {
  protocol: "cake.artifact/v1",
  id: lineageId,
  sessionId: "owner",
  revision: 1,
  kind: "widget",
  payload: {
    language: "html",
    source,
    brief: "Board",
    generationSessionId: "private",
    browser: { digest: "b".repeat(64) },
  },
  fallback: { markdown: "Board" },
};
/** What the widget offers to its own code. */
interface WidgetApi {
  getSnapshot(): { hydrated: boolean; version: number; value: JsonValue; error: string | null };
  replace(value: JsonValue, expectedVersion?: number): Promise<ArtifactState>;
  update(
    edits: ArtifactStateUpdate["edits"],
    expectedVersion?: number,
    initialValue?: JsonValue,
  ): Promise<ArtifactState>;
}
type Input<Command extends keyof Client["artifacts"]> = Parameters<Client["artifacts"][Command]>[0];
type Refusal = Error & { conflict?: { path: string | null; version: number } };

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  cleanup();
  for (const stop of cleanups.splice(0).toReversed()) await stop();
});

/** Real storage on disk behind two windows, each with its own stores and the real page. */
async function openBoard(saved?: JsonValue) {
  const root = await mkdtemp(join(tmpdir(), "cake-partial-saves-"));
  const windows: Array<ReturnType<typeof artifactObserverWorkflowEvents>> = [];
  const backend = ManagedRuntime.make(
    Layer.mergeAll(
      fakeApplicationState({ snapshot: defaultApplicationState }),
      makeArtifactStorageLive(root).pipe(
        Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
      ),
      fakeSessionFamilyStorage({
        withMemberLock: (_id, effect) => effect,
        familyForMember: () => Effect.succeed(undefined),
      }),
      fakeClientEvents({
        sendTo: () => true,
        broadcast: (event) => {
          if (event.type === "artifact-state-invalidated")
            for (const window of windows) void window.emit(event);
        },
      }),
    ),
  );
  cleanups.push(async () => {
    await backend.dispose();
    await rm(root, { recursive: true, force: true });
  });
  await backend.runPromise(
    workflows.create({
      sessionId: "owner",
      lineageId,
      snapshot: artifact,
      workingDirectory: "/project",
      ...(saved === undefined ? null : { stagedState: { expectedVersion: 0, value: saved } }),
    }),
  );

  /** Characters that went between the windows and the backend. */
  const traffic: Array<{ command: string; sent: number; received: number }> = [];
  const openView = async () => {
    const widgets = runningWidgets(source);
    /** Carries a value as the connection does. */
    const carry = <Value,>(
      command: string,
      part: "payloadSchema" | "successSchema" | "errorSchema",
      value: Value,
    ) => {
      const schema = ArtifactRpc.requests.get(`artifacts.${command}`)![part];
      // SAFETY: the schemas of these commands need no services, and decode what they encoded.
      const codec = Schema.fromJsonString(schema as unknown as Schema.Codec<Value>);
      const text = Schema.encodeSync(codec)(value);
      return { length: text.length, value: Schema.decodeUnknownSync(codec)(text) };
    };
    const remote =
      <Input, Output>(command: string, run: (input: Input) => Promise<Output>) =>
      async (input: Input) => {
        const request = carry(command, "payloadSchema", input);
        const result = await run(request.value).catch((failure: Error) => {
          const cause = carry(command, "errorSchema", failure).value;
          throw new ClientError("rejected", command, cause.message, "", { cause });
        });
        const answer = carry(command, "successSchema", result);
        traffic.push({ command, sent: request.length, received: answer.length });
        return answer.value;
      };
    const fixture = createRendererStoreFixture({
      client: {
        inlineWidgets: { open: widgets.open },
        artifacts: {
          stateRead: remote<Input<"stateRead">, ArtifactStateSince>("stateRead", (input) =>
            backend.runPromise(artifactState.readSince(input)),
          ),
          stateReplace: remote<Input<"stateReplace">, ArtifactState>("stateReplace", (input) =>
            backend.runPromise(artifactState.replace(input)),
          ),
          stateUpdate: remote<Input<"stateUpdate">, ArtifactStateSince>("stateUpdate", (input) =>
            backend.runPromise(artifactState.update(input)),
          ),
        },
      },
    });
    const events = artifactObserverWorkflowEvents(fixture.root);
    const view = render(
      <StoreProvider store={fixture.root}>
        <ArtifactHost
          record={{
            artifact,
            workspacePath: "/project",
            digest: "a".repeat(64),
            createdAt: "",
            updatedAt: "",
          }}
          inlineWidgets={fixture.root.inlineWidgetStore}
          stateSessionId="owner"
        />
      </StoreProvider>,
    );
    windows.push(events);
    cleanups.push(async () => {
      windows.splice(windows.indexOf(events), 1);
      widgets.close();
      view.unmount();
      await events[Symbol.asyncDispose]();
      fixture[Symbol.dispose]();
    });
    const { page } = await widgets.within(view.container);
    // SAFETY: the bridge that every compiled artifact widget contains.
    const api = Reflect.get(page, "cakeArtifact") as WidgetApi;
    await waitFor(() => expect(api.getSnapshot().hydrated).toBe(true));
    return api;
  };
  const mac = await openView();
  const ipad = await openView();
  const agent = (input: Omit<ArtifactStateUpdate, "lineageId">) =>
    backend.runPromise(
      artifactState.updateWithReceipt({ ...input, lineageId, sessionId: "owner" }),
    );
  const stored = () => backend.runPromise(artifactState.read({ sessionId: "owner", lineageId }));
  const settled = async () => {
    const state = await stored();
    for (const view of [mac, ipad])
      await waitFor(() =>
        expect(view.getSnapshot()).toEqual({
          hydrated: true,
          error: null,
          version: state.version,
          value: state.value,
        }),
      );
    return state.value;
  };
  return { mac, ipad, agent, settled, stored, traffic };
}
const refused = (save: Promise<unknown>) =>
  save.then(
    () => {
      throw new Error("The save went through");
    },
    (error: Refusal) => error,
  );

it("keeps changes of two open copies and an agent to different fields of one version", async () => {
  const { mac, ipad, agent, settled } = await openBoard({
    title: "Plan",
    color: "red",
    done: false,
  });
  const results = await Promise.all([
    mac.update([{ op: "set", path: "/title", value: "From the Mac" }], 1),
    ipad.update([{ op: "set", path: "/color", value: "blue" }], 1),
    agent({ expectedVersion: 1, edits: [{ op: "set", path: "/done", value: true }] }),
  ]);
  expect(results.map(({ version }) => version).toSorted()).toEqual([2, 3, 4]);
  expect(await settled()).toEqual({ title: "From the Mac", color: "blue", done: true });
});

it("refuses the later of two changes to one field, names it, and lets the widget go on", async () => {
  const { mac, ipad, agent, settled } = await openBoard({ title: "Plan", color: "red" });
  await mac.update([{ op: "set", path: "/title", value: "Mac" }], 1);
  const clash = await refused(
    ipad.update(
      [
        { op: "set", path: "/color", value: "blue" },
        { op: "set", path: "/title", value: "iPad" },
      ],
      1,
    ),
  );
  expect(clash.conflict).toEqual({ path: "/title", version: 2 });
  expect(clash.message).toContain("/title has changed since version 1. Nothing was saved.");
  // By then the copy has the other value, so that it can show both. Nothing was saved halfway.
  expect(ipad.getSnapshot()).toMatchObject({
    version: 2,
    error: null,
    value: { title: "Mac", color: "red" },
  });
  await expect(
    agent({ expectedVersion: 1, edits: [{ op: "remove", path: "/title" }] }),
  ).rejects.toThrow("/title has changed since version 1. Nothing was saved.");
  // The same value is a clash too: two people who each count one up must not count once.
  expect(
    (await refused(ipad.update([{ op: "set", path: "/title", value: "Mac" }], 1))).conflict?.path,
  ).toBe("/title");
  // The user decided: the edit is now written for the version that the copy shows.
  await ipad.update([{ op: "set", path: "/title", value: "iPad" }]);
  expect(await settled()).toEqual({ title: "iPad", color: "red" });
});

it("saves quick changes of one copy in order, also with somebody else's save between them", async () => {
  const { mac, ipad, settled } = await openBoard({ text: "", other: 0 });
  // Somebody types. Each save still names the version in which they started.
  const typing = ["a", "ab", "abc"].map((value) =>
    mac.update([{ op: "set", path: "/text", value }], 1),
  );
  await ipad.update([{ op: "set", path: "/other", value: 1 }], 1);
  await Promise.all(typing);
  await ipad.update([{ op: "set", path: "/other", value: 2 }], 1);
  await mac.update([{ op: "set", path: "/text", value: "abcd" }], 1);
  expect(await settled()).toEqual({ text: "abcd", other: 2 });
  // The copy's own saves don't hide a real clash.
  await ipad.update([{ op: "set", path: "/text", value: "iPad" }]);
  expect(
    (await refused(mac.update([{ op: "set", path: "/text", value: "abcde" }], 1))).conflict?.path,
  ).toBe("/text");
});

it("finds list entries again after somebody added, removed and moved others", async () => {
  const card = (id: string) => ({ id, title: id, done: false });
  const { mac, ipad, agent, settled } = await openBoard({ cards: ["a", "b", "c", "d"].map(card) });
  // The agent removes the first, moves the last to the front and adds one.
  await agent({
    expectedVersion: 1,
    edits: [{ op: "set", path: "/cards", value: [card("d"), card("new"), card("b"), card("c")] }],
  });
  await mac.update([{ op: "set", path: "/cards/1/title", value: "B!" }], 1);
  await ipad.update(
    [
      { op: "set", path: "/cards/-", value: card("mine") },
      { op: "remove", path: "/cards/2" },
      { op: "set", path: "/cards/3/title", value: "Mine!" },
    ],
    1,
  );
  expect(await settled()).toEqual({
    cards: [
      card("d"),
      card("new"),
      { ...card("b"), title: "B!" },
      { ...card("mine"), title: "Mine!" },
    ],
  });
  const gone = await refused(mac.update([{ op: "set", path: "/cards/0/done", value: true }], 1));
  expect(gone.conflict?.path).toBe("/cards/0/done");
});

it("lets copies with different changes start from the initial value of a widget that was never saved", async () => {
  const { mac, ipad, settled } = await openBoard();
  const initial = { title: "New", votes: 0 };
  await Promise.all([
    mac.update([{ op: "set", path: "/title", value: "Lunch" }], 0, initial),
    ipad.update([{ op: "set", path: "/votes", value: 1 }], 0, initial),
  ]);
  expect(await settled()).toEqual({ title: "Lunch", votes: 1 });
  expect(
    (await refused(mac.update([{ op: "set", path: "/votes", value: 1 }], 0, initial))).conflict,
  ).toMatchObject({ path: "/votes" });
});

it("keeps the rules for widgets that save the whole value, next to ones that save changes", async () => {
  const { mac, ipad, agent, settled } = await openBoard({ title: "Plan", color: "red" });
  await mac.replace({ title: "Whole", color: "red" }, 1);
  const stale = await refused(ipad.replace({ title: "Plan", color: "blue" }, 1));
  expect(stale.message).toContain("is at version 2, not 1");
  expect(stale.conflict?.path).toBeNull();
  // A change that was made before the whole save still finds its field untouched.
  await ipad.update([{ op: "set", path: "/color", value: "blue" }], 1);
  await agent({ expectedVersion: 3, edits: [{ op: "set", path: "/note", value: "Hi" }] });
  expect((await refused(mac.replace({ title: "Old" }, 2))).conflict?.path).toBeNull();
  expect(await settled()).toEqual({ title: "Whole", color: "blue", note: "Hi" });
});

it("rejects edits that do not fit without touching the saved data or the copy", async () => {
  const { mac, settled, stored } = await openBoard({ title: "Plan" });
  const before = await stored();
  for (const [edits, reason] of [
    [[], "1 to 1000 edits"],
    [Array.from({ length: 1001 }, () => ({ op: "set", path: "/n", value: 1 })), "1 to 1000 edits"],
    [[{ op: "replace", path: "/title", value: 1 }], "1 to 1000 edits"],
    [[{ op: "set", path: "/title", value: undefined }], "must be JSON"],
    [[{ op: "set", path: "/missing/title", value: 1 }], "Missing JSON pointer parent"],
  ] as const)
    expect((await refused(mac.update(edits as never))).message).toContain(reason);
  expect(await stored()).toEqual(before);
  await mac.update([{ op: "set", path: "/title", value: "Fine" }]);
  expect(await settled()).toEqual({ title: "Fine" });
});

it("sends little for a small change in a large state", async () => {
  const cards = Array.from({ length: 5_000 }, (_, index) => ({
    id: `card-${index}`,
    title: `Card ${index}`,
    text: "x".repeat(150),
    done: false,
  }));
  const { mac, settled, traffic } = await openBoard({ cards });
  const measure = async (save: () => Promise<unknown>) => {
    await settled();
    traffic.length = 0;
    await save();
    await settled();
    await vi.waitFor(() =>
      expect(traffic.filter(({ command }) => command === "stateRead")).toHaveLength(2),
    );
    return traffic.reduce((sum, { sent, received }) => sum + sent + received, 0);
  };
  const whole = await measure(() =>
    mac.replace({ cards: cards.map((card, at) => (at === 9 ? { ...card, done: true } : card)) }),
  );
  const part = await measure(() =>
    mac.update([{ op: "set", path: "/cards/9/done", value: false }]),
  );
  expect(whole).toBeGreaterThan(4_000_000);
  expect(part).toBeLessThan(2_000);
});
