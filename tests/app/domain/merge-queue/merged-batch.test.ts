import { Effect } from "effect";
import { expect, it } from "vitest";
import {
  withdrawnByResolution,
  type MergeQueue,
} from "../../../../src/contracts/worktrees/auto-merge";
import { gate, isLanded, settled } from "../../../helpers/merge-queue/harness";
import { failure, setup } from "../../../helpers/merge-queue/memory";

/** What Cake does with the sessions of a batch once it is on the target branch. */

const merged = (...sessionIds: string[]) => ({
  sessions: sessionIds.map((sessionId) => ({
    sessionId,
    outcome: "merged",
    landedCommit: expect.any(String),
  })),
});

it("shows a whole batch as merged before it closes a session, and runs the next one meanwhile", async () => {
  const project = setup();
  const closing = gate();
  const closed: string[] = [];
  let recorded: unknown;
  await project.start((cake) =>
    Effect.gen(function* () {
      project.during.closing = (sessionId) =>
        Effect.gen(function* () {
          closed.push(sessionId);
          if (sessionId !== "alpha") return;
          recorded = yield* cake.batches;
          yield* closing.wait;
        });
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      const seen: Array<MergeQueue | undefined> = [];
      const queue = yield* cake.until((item) => {
        seen.push(item);
        return closed.length > 0 && item?.activity === undefined;
      });
      expect(recorded).toMatchObject([merged("alpha", "beta")]);
      expect(queue).toMatchObject({ sessions: [], closing: ["alpha", "beta"] });
      // No look at the queue ever saw a part of the batch merged.
      expect(new Set(seen.map((item) => item?.closing?.length ?? 0))).toEqual(new Set([0, 2]));

      yield* cake.join("gamma", { "gamma.txt": "gamma\n" });
      const next = yield* cake.until((item) => item?.closing?.length === 3);
      expect(next?.closing).toEqual(["alpha", "beta", "gamma"]);
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map(([batch]) => batch?.endedAt !== undefined)),
      );
      expect(yield* cake.batches).toMatchObject([merged("gamma"), merged("alpha", "beta")]);
      expect(closed).toEqual(["alpha"]);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "ready" });

      closing.open();
      yield* cake.until(settled);
      for (const sessionId of ["alpha", "beta", "gamma"])
        expect(isLanded(yield* cake.request(sessionId))).toBe(true);
    }),
  );
  expect(closed).toEqual(["alpha", "beta", "gamma"]);
  expect(project.announced).toEqual(["alpha", "beta", "gamma"]);
  expect(project.checks()).toHaveLength(2);
  expect(project.subjects()).toEqual(["Work of gamma", "Work of beta", "Work of alpha", "Base"]);
});

it.each(["before the first session closed", "while it deleted the first worktree"])(
  "closes the rest of a merged batch once after Cake quit %s",
  async (moment) => {
    const project = setup();
    const resolvedFirst = moment === "while it deleted the first worktree";
    const quitting = gate();
    await project.start((cake) =>
      Effect.gen(function* () {
        const alpha = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" });
        let reached = false;
        project.during.closing = () =>
          Effect.gen(function* () {
            if (resolvedFirst)
              yield* cake.storage.invalidateAutoMerge(alpha, undefined, withdrawnByResolution);
            reached = true;
            yield* quitting.wait;
          });
        yield* cake.until(() => reached);
        expect(yield* cake.batches).toMatchObject([merged("alpha", "beta")]);
      }),
    );
    const closed: string[] = [];
    project.during.closing = (sessionId) => Effect.sync(() => void closed.push(sessionId));
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.until(() =>
          Effect.all([cake.request("alpha"), cake.request("beta")]).pipe(
            Effect.map((requests) => requests.every((request) => request?.outcome !== undefined)),
          ),
        );
        for (const sessionId of ["alpha", "beta"])
          expect(yield* cake.request(sessionId)).toMatchObject({
            state: "landed",
            outcome: { merged: true, resolutionSucceeded: true },
          });
        yield* cake.pass;
        expect(yield* cake.batches).toMatchObject([merged("alpha", "beta")]);
      }),
    );
    expect(closed).toEqual(resolvedFirst ? ["beta"] : ["alpha", "beta"]);
    expect(project.announced).toEqual(["alpha", "beta"]);
    expect(project.checks()).toHaveLength(1);
    expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
  },
);

it.each(["cannot be resolved", "fails unexpectedly once"])(
  "closes the rest of a merged batch when its first session %s",
  async (what) => {
    const project = setup();
    const refused = what === "cannot be resolved";
    const closed: string[] = [];
    project.during.closing = (sessionId) =>
      Effect.suspend(() => {
        closed.push(sessionId);
        if (sessionId !== "alpha" || closed.length > 1) return Effect.void;
        return refused ? Effect.succeed("A program still runs") : failure("The disk is gone");
      });
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" });
        yield* cake.until(settled);
        expect(yield* cake.request("beta")).toMatchObject({ state: "landed" });
        expect(yield* cake.request("alpha")).toMatchObject({
          state: refused ? "failed" : "landed",
          outcome: { merged: true, resolutionSucceeded: !refused },
        });
        expect(yield* cake.batches).toMatchObject([merged("alpha", "beta")]);
      }),
    );
    expect(closed).toEqual(refused ? ["alpha", "beta"] : ["alpha", "beta", "alpha"]);
  },
);
