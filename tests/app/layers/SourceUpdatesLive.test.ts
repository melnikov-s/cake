import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Queue, Stream } from "effect";
import { expect, vi } from "vitest";
import type { SourceUpdateStatus } from "../../../src/contracts/application/source-update";
import { DesktopSharingError } from "../../../src/contracts/desktop/desktop-sharing-data";
import {
  makeSourceUpdatesLive,
  type SourceUpdatesOptions,
} from "../../../src/layers/SourceUpdatesLive";
import {
  ClientConnections,
  ClientConnectionsLive,
} from "../../../src/services/clients/ClientConnections";
import { DesktopSharing } from "../../../src/services/electron/DesktopSharing";
import { SourceUpdates } from "../../../src/services/electron/SourceUpdates";
import { SourceBuildError, SourceBuilds } from "../../../src/services/source-builds/SourceBuilds";
import { BackendRecovery } from "../../../src/services/startup/BackendRecovery";

const browser = 1;
const window = 2;

/** An update of a Cake whose checkout, builds and launcher the test controls. */
const setup = Effect.fn("Test.setup")(function* (
  options: Partial<SourceUpdatesOptions> = {},
  resume: DesktopSharing["Service"]["resume"] = () => Effect.void,
  selection: Effect.Effect<void, SourceBuildError> = Effect.void,
) {
  const changes = yield* Queue.unbounded<void>();
  const checked = yield* Queue.unbounded<number>();
  const checkout = { commits: 0 };
  const built = yield* Deferred.make<string, SourceBuildError>();
  const host = {
    trial: false,
    send: vi.fn(() => true),
    started: vi.fn(async () => true),
    settled: vi.fn(),
    quit: vi.fn(),
    abandon: vi.fn(),
    ...options,
  };
  const deleteOthers = vi.fn();
  const context = yield* Layer.build(
    makeSourceUpdatesLive(host).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(SourceBuilds, {
            newerCommits: () =>
              Effect.sync(() => checkout.commits).pipe(
                Effect.tap((count) => Queue.offer(checked, count)),
              ),
            checkoutChanges: () => Stream.fromQueue(changes),
            build: (onStep) => Effect.andThen(onStep("build"), Deferred.await(built)),
            selectRunning: () => selection,
            deleteOthers: () => Effect.sync(() => void deleteOthers()),
          }),
          Layer.effect(
            ClientConnections,
            Effect.map(ClientConnections, (connections) => ({
              ...connections,
              nativeId: (id: number) => (id === window ? 7 : undefined),
            })),
          ).pipe(Layer.provide(ClientConnectionsLive)),
          Layer.succeed(BackendRecovery, { awaitReady: () => Effect.void }),
        ),
      ),
    ),
  );
  const updates = yield* Effect.provide(SourceUpdates, context);
  const sharing = {
    handoff: () => ({ port: 4318, sessions: [] }),
    resume: vi.fn(resume),
  } as unknown as DesktopSharing["Service"];
  const seen = yield* Queue.unbounded<SourceUpdateStatus>();
  yield* updates.observe(browser).pipe(
    Stream.runForEach((status) => Queue.offer(seen, status)),
    Effect.forkScoped,
  );
  return {
    updates,
    sharing,
    host,
    deleteOthers,
    built,
    settle: updates.settle(sharing).pipe(Effect.forkScoped),
    next: Queue.take(seen).pipe(Effect.timeout("2 seconds")),
    commit: Effect.suspend(() => {
      checkout.commits += 1;
      return Queue.offer(changes, undefined).pipe(
        Effect.andThen(
          Stream.fromQueue(checked).pipe(
            Stream.filter((n) => n === checkout.commits),
            Stream.runHead,
          ),
        ),
      );
    }),
  };
});

it.live("starts ordinary restoration without waiting on a missing network", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const { host, settle } = yield* setup({}, (handoff) => {
      expect(handoff).toBeUndefined();
      return Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never));
    });
    yield* settle;
    yield* Deferred.await(started);
    yield* Effect.promise(() => vi.waitFor(() => expect(host.started).toHaveBeenCalledOnce()));
  }).pipe(Effect.scoped),
);

it.live("offers new commits, builds after a click and restarts into the build", () =>
  Effect.gen(function* () {
    const { updates, host, built, settle, next, commit } = yield* setup();
    yield* settle;
    expect(yield* next).toEqual({ status: "none" });
    // Nothing to update to.
    yield* updates.start();
    yield* commit;
    expect(yield* next).toEqual({ status: "available", commits: 1 });
    expect(host.quit).not.toHaveBeenCalled();
    yield* updates.start();
    expect(yield* next).toMatchObject({ status: "updating", step: "dependencies" });
    // A second window's click changes nothing.
    yield* updates.start();
    expect(yield* next).toMatchObject({ status: "updating", step: "build" });
    yield* commit;
    yield* Deferred.succeed(built, "/builds/new");
    let status = yield* next;
    while (status.status === "updating" && status.step !== "restart") status = yield* next;
    expect(status).toMatchObject({ status: "updating", step: "restart" });
    yield* Effect.promise(() => vi.waitFor(() => expect(host.quit).toHaveBeenCalledOnce()));
    expect(host.send).toHaveBeenLastCalledWith({
      type: "cake:restart",
      directory: "/builds/new",
      handoff: { sharing: { port: 4318, sessions: [] } },
    });
    expect(updates.restarting()).toBe(true);
  }).pipe(Effect.scoped),
);

it.live("keeps running after a failed build and says why until the user tries again", () =>
  Effect.gen(function* () {
    const { updates, host, built, settle, next, commit } = yield* setup();
    yield* settle;
    yield* next;
    yield* commit;
    yield* next;
    yield* updates.start();
    yield* next;
    yield* next;
    yield* Deferred.fail(built, new SourceBuildError({ message: "Not built", details: "Line 1" }));
    const failed = { status: "failed", message: "Not built", details: "Line 1" };
    expect(yield* next).toEqual(failed);
    // More commits don't hide that this update failed.
    yield* commit;
    expect(yield* updates.observe(browser).pipe(Stream.runHead)).toMatchObject({ value: failed });
    expect(host.quit).not.toHaveBeenCalled();
    expect(updates.restarting()).toBe(false);
    yield* updates.start();
    expect(yield* next).toMatchObject({ status: "updating" });
  }).pipe(Effect.scoped),
);

it.live("says that Cake returned to the previous build", () =>
  Effect.gen(function* () {
    const { commit, next, settle } = yield* setup({
      failure: { message: "The new version stopped while it was starting.", details: "Error" },
    });
    yield* settle;
    yield* next;
    yield* commit;
    expect(yield* next).toMatchObject({ status: "failed", details: "Error" });
  }).pipe(Effect.scoped),
);

it.live("reports a new build as started once it shares again and shows its window", () =>
  Effect.gen(function* () {
    const { updates, sharing, host, settle } = yield* setup({
      trial: true,
      handoff: { sharing: { port: 4318, sessions: [] } },
    });
    yield* settle;
    yield* Effect.promise(() => vi.waitFor(() => expect(sharing.resume).toHaveBeenCalledOnce()));
    expect(sharing.resume).toHaveBeenCalledWith({ port: 4318, sessions: [] });
    // The page of a browser says nothing about the window.
    expect(host.started).not.toHaveBeenCalled();
    yield* updates.observe(window).pipe(Stream.runHead);
    yield* Effect.promise(() => vi.waitFor(() => expect(host.started).toHaveBeenCalledOnce()));
    expect(host.abandon).not.toHaveBeenCalled();
  }).pipe(Effect.scoped),
);

it.live("gives up a new build that can't share again, because its user may be away", () =>
  Effect.gen(function* () {
    const { updates, host, settle } = yield* setup(
      { trial: true, handoff: { sharing: { port: 4318, sessions: [] } } },
      () => Effect.fail(new DesktopSharingError({ message: "Port in use" })),
    );
    yield* settle;
    yield* updates.observe(window).pipe(Stream.runHead);
    yield* Effect.promise(() =>
      vi.waitFor(() => expect(host.abandon).toHaveBeenCalledWith(expect.stringContaining("Port"))),
    );
    expect(host.started).not.toHaveBeenCalled();
  }).pipe(Effect.scoped),
);

const notSelected = Effect.fail(new SourceBuildError({ message: "Disk full", details: "" }));
it.live.each([
  { accepted: true, selection: Effect.void, settled: 1, deleted: 1 },
  // The launcher is gone or does not answer: it may still start the previous build.
  { accepted: false, selection: Effect.void, settled: 0, deleted: 0 },
  // The next start may choose the previous build, which must also still exist.
  { accepted: true, selection: notSelected, settled: 0, deleted: 0 },
])(
  "is settled only once accepted and selected for the next start ($accepted, $settled)",
  ({ accepted, selection, settled, deleted }) =>
    Effect.gen(function* () {
      const answer = Promise.withResolvers<boolean>();
      const requested = Promise.withResolvers<void>();
      const { updates, host, deleteOthers, sharing } = yield* setup(
        {
          trial: true,
          started: () => {
            requested.resolve();
            return answer.promise;
          },
        },
        undefined,
        selection,
      );
      yield* updates.observe(window).pipe(Stream.runHead);
      const settling = yield* updates.settle(sharing).pipe(Effect.forkScoped);
      yield* Effect.promise(() => requested.promise);
      expect(host.settled).not.toHaveBeenCalled();
      expect(deleteOthers).not.toHaveBeenCalled();
      answer.resolve(accepted);
      yield* Fiber.join(settling);
      expect(host.settled).toHaveBeenCalledTimes(settled);
      expect(deleteOthers).toHaveBeenCalledTimes(deleted);
    }).pipe(Effect.scoped),
);
