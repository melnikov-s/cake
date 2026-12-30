import { Effect, Stream } from "effect";
import { effect, observable } from "r-state-tree";
import { expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../../src/contracts/cake-chats/cake-chat-identity";
import type { DiscussionThreadMetadata } from "../../../../src/contracts/discussion-sessions/discussion-session-data";
import { SubagentHandleId } from "../../../../src/contracts/subagents/subagent-data";
import { workerMetadataFixture } from "../fixtures/subagent-projection-fixture";
import { createModelObserver } from "../../../../src/renderer/observers/models";
import { createRendererStoreFixture } from "../renderer-store-fixture";
import { projectRecord, sessionSummary } from "../fixtures/catalog-fixtures";
import { observerClient, observerRuntime } from "./observer-test-runtime";

const timestamp = "2026-01-01T00:00:00Z";
const thread = (parentSessionId: string, sidecarSessionId: string): DiscussionThreadMetadata => ({
  id: `thread-${sidecarSessionId}`,
  workingDirectory: "/cake",
  parentSessionId,
  sidecarSessionId,
  title: `${sidecarSessionId} discussion`,
  running: false,
  status: "open",
  createdAt: timestamp,
  updatedAt: timestamp,
});
const handleId = SubagentHandleId.make("10000000-0000-4000-8000-000000000001");

it("discovers all projects' cold owners and nested metadata without opening conversations, and releases demand when hidden", async () => {
  using fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/cake" }), projectRecord({ path: "/other" })],
    sessions: [
      sessionSummary({ sessionId: "cold", projectPath: "/cake" }),
      sessionSummary({ sessionId: "other", projectPath: "/other" }),
    ],
  });
  const pane = observable({ visible: true });
  const stopped: string[] = [];
  const live = <A>(id: string, value: A) =>
    Stream.succeed(value).pipe(
      Stream.concat(Stream.never),
      Stream.ensuring(
        Effect.sync(() => {
          stopped.push(id);
        }),
      ),
    );
  const discussions = vi.fn(({ parentSessionId }: { parentSessionId: string }) =>
    live(
      `discussion:${parentSessionId}`,
      parentSessionId === "cold"
        ? [thread("cold", "sidecar")]
        : parentSessionId === "sidecar"
          ? [thread("sidecar", "nested-sidecar")]
          : [],
    ),
  );
  const workers = vi.fn(({ parentSessionId }: { parentSessionId: string }) =>
    live(
      `worker:${parentSessionId}`,
      parentSessionId === "nested-sidecar"
        ? [
            workerMetadataFixture({
              parentSessionId,
              handleId,
              task: "Nested real worker",
              status: "running",
              streaming: true,
            }),
          ]
        : [],
    ),
  );
  const fullConversation = vi.fn(() => Stream.never);
  const fullWorkers = vi.fn(() => Stream.never);
  const fullDiscussions = vi.fn(() => Stream.never);
  const globalDiscussions = vi.fn(() => live("global-discussions", []));
  const observer = createModelObserver(
    observerRuntime(
      observerClient({
        projects: { observeCatalog: () => Stream.never },
        managedWorktrees: {
          observeCatalog: () => Stream.never,
          observeOperations: () => Stream.never,
        },
        automations: { observe: () => Stream.never },
        cakeChats: {
          observeCatalog: () => Stream.never,
          observeSideChatMetadata: globalDiscussions,
        },
        conversations: { observe: fullConversation },
        subagents: { observeMetadata: workers, observeWorker: fullWorkers },
        discussionSessions: {
          observeMetadata: discussions,
          observeCatalog: fullDiscussions,
          observe: fullConversation,
        },
      }),
    ),
  );
  observer.observe({
    projection: fixture.models,
    navigationTargets: () =>
      pane.visible ? fixture.root.conversationNavigatorStore.metadataTargets() : [],
    loadedProjectSessions: () => [],
    // The root starts global Cake Chat even without transcript demand. Keep its models loaded.
    loadedCakeChatIds: () => fixture.root.cakeChatCollectionStore.registry.targets,
    projectSessionCatalogQueries: () => [],
    cakeChatCatalogQueries: () => [],
    projectSessionTargets: () => [],
    cakeChatTargets: () => [],
  });
  try {
    await vi.waitFor(() =>
      expect(
        fixture.root.conversationNavigatorStore
          .ownedConversations("nested-sidecar")
          .map((node) => node.title),
      ).toContain("Nested real worker"),
    );
    expect(fixture.models.projectConversations).toHaveLength(0);
    expect(fixture.models.discussionConversations).toHaveLength(0);
    expect(fixture.root.sessionRegistry.targets).toHaveLength(0);
    expect(fullConversation).not.toHaveBeenCalled();
    expect(fullWorkers).not.toHaveBeenCalled();
    expect(fullDiscussions).not.toHaveBeenCalled();
    expect(discussions.mock.calls.map(([input]) => input.parentSessionId)).toEqual(
      expect.arrayContaining(["cold", "other", "sidecar", "nested-sidecar"]),
    );
    expect(globalDiscussions).toHaveBeenCalledWith({ sessionId: CAKE_CHAT_SESSION_ID });
    pane.visible = false;
    await vi.waitFor(() =>
      expect(stopped).toEqual(
        expect.arrayContaining([
          "discussion:cold",
          "worker:cold",
          "discussion:other",
          "global-discussions",
          "discussion:sidecar",
          "worker:sidecar",
          "discussion:nested-sidecar",
          "worker:nested-sidecar",
        ]),
      ),
    );
    expect(fixture.models.projectConversations).toHaveLength(0);
  } finally {
    observer.stop();
  }
});

it.each([100, 500, 1000])(
  "counts metadata subscriptions separately from transcript demand across %i cold sessions",
  async (count) => {
    using fixture = createRendererStoreFixture({
      projects: [projectRecord({ path: "/cake" })],
      sessions: Array.from({ length: count }, (_, index) =>
        sessionSummary({ sessionId: `cold-${index}`, projectPath: "/cake" }),
      ),
    });
    const visible = observable({ value: true });
    const stopped = vi.fn();
    const metadata = vi.fn(() => Stream.never.pipe(Stream.ensuring(Effect.sync(stopped))));
    const full = vi.fn(() => Stream.never);
    const runtime = observerRuntime(
      observerClient({
        projects: { observeCatalog: () => Stream.never },
        managedWorktrees: {
          observeCatalog: () => Stream.never,
          observeOperations: () => Stream.never,
        },
        automations: { observe: () => Stream.never },
        cakeChats: { observeCatalog: () => Stream.never, observeSideChatMetadata: metadata },
        conversations: { observe: full },
        subagents: { observeMetadata: metadata, observeWorker: full },
        discussionSessions: { observeMetadata: metadata, observeCatalog: full, observe: full },
      }),
    );
    const observer = createModelObserver(runtime);
    observer.observe({
      projection: fixture.models,
      navigationTargets: () =>
        visible.value ? fixture.root.conversationNavigatorStore.metadataTargets() : [],
      projectSessionCatalogQueries: () => [],
      projectSessionTargets: () => [],
      cakeChatTargets: () => [],
    });
    try {
      // One worker and one Discussion metadata stream per eligible owner, plus global Cake Chat.
      const subscriptions = 2 * (count + 1);
      await vi.waitFor(() => expect(metadata).toHaveBeenCalledTimes(subscriptions));
      expect(full).not.toHaveBeenCalled();
      visible.value = false;
      await vi.waitFor(() => expect(stopped).toHaveBeenCalledTimes(subscriptions));
    } finally {
      observer.stop();
      await runtime.dispose();
    }
  },
);

it("keeps metadata demand stable across activity snapshots and updates it when nested ownership changes", () => {
  using fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/cake" })],
    sessions: [sessionSummary({ sessionId: "owner", projectPath: "/cake" })],
  });
  const catalog = fixture.models.discussionCatalog("owner");
  catalog.metadataLoaded = true;
  catalog.metadata.push(thread("owner", "sidecar"));
  const demanded = vi.fn();
  const stop = effect(() => demanded(fixture.root.conversationNavigatorStore.metadataTargets()));
  try {
    expect(demanded).toHaveBeenCalledTimes(1);
    catalog.metadata.splice(0, 1, { ...thread("owner", "sidecar"), running: true });
    expect(demanded).toHaveBeenCalledTimes(1);
    const nested = fixture.models.discussionCatalog("sidecar");
    nested.metadataLoaded = true;
    nested.metadata.push(thread("sidecar", "nested"));
    expect(
      demanded.mock.lastCall?.[0].map((target: { sessionId: string }) => target.sessionId),
    ).toContain("nested");
    const count = demanded.mock.calls.length;
    nested.metadata.splice(0, 1, { ...thread("sidecar", "nested"), title: "Updated title" });
    expect(demanded).toHaveBeenCalledTimes(count);
    catalog.metadata.splice(0, 1);
    expect(
      demanded.mock.lastCall?.[0].map((target: { sessionId: string }) => target.sessionId),
    ).not.toContain("nested");
  } finally {
    stop();
  }
});
