import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { runPass } from "../../../src/domain/worktrees/autoMerge";
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import { startDelegation } from "./claude-delegation";

// Claude commits, declares readiness and is landed by auto-merge. In all but the first task, an
// agent of Claude's own goes on in the worktree after that, and ends in some way.
const agents = ["completed", "failed", "stopped", "exited"] as const;
const { project, fake, heard, git, until, backend, ready, delegate, requestOf, close } =
  await startDelegation((task) =>
    task === "alone" ? "FINISH THE TASK" : `FINISH THE TASK, LEAVE THE AGENT ${task}`,
  );
try {
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* ready;
      const sessions = yield* CakeSessionRuntimes;
      type Binding = Effect.Success<ReturnType<typeof delegate>>;
      const landed = Effect.fn("Test.landed")(function* ({ sessionId, workingDirectory }: Binding) {
        const request = yield* until(requestOf(sessionId), (found) =>
          ["landed", "failed"].includes(found?.state ?? ""),
        );
        assert.equal(request?.state, "landed", JSON.stringify(request));
        assert.equal(request?.outcome?.resolutionSucceeded, true, JSON.stringify(request));
        assert.equal(git("rev-parse", "HEAD"), request?.commit);
        assert.equal(existsSync(workingDirectory), false);
      });

      const alone = yield* delegate("alone");
      yield* landed(alone);
      assert.equal(alone.integration, "cake.claude");
      assert.notEqual(alone.workingDirectory, project);
      assert.equal(git("log", "-1", "--format=%s"), "Claude's change");
      assert.equal(existsSync(join(project, "feature.txt")), true);
      // The result comes back to the chat that asked for it.
      yield* until(
        Effect.sync(() => heard.join("\n")),
        (text) => text.includes("The change is committed and checked."),
      );

      for (const ending of agents)
        yield* Effect.gen(function* () {
          const before = git("rev-parse", "HEAD");
          const task = yield* delegate(ending);
          // Usually no window shows a delegated session. An open one must make no difference.
          if (ending === "failed" || ending === "exited") {
            yield* until(sessions.liveSessions(), (live) =>
              live.some(({ sessionId }) => sessionId === task.sessionId),
            );
            yield* sessions.acquireSession(task.sessionId);
          }
          fake.signal(`${ending}-start`, "now");
          // Claude has declared readiness and its turn is over, but its agent goes on.
          yield* until(requestOf(task.sessionId), (request) => request !== undefined);
          yield* until(
            requestOf(task.sessionId),
            (found) => found?.message === "Waiting for task completion",
          );
          yield* runPass();
          const waiting = yield* requestOf(task.sessionId);
          assert.equal(waiting?.state, "pending", `${ending}: ${JSON.stringify(waiting)}`);
          assert.equal(waiting?.message, "Waiting for task completion");
          assert.equal(git("rev-parse", "HEAD"), before);
          assert.equal(existsSync(task.workingDirectory), true);
          if (ending === "exited") fake.kill();
          else fake.signal(ending, ending);
          if (ending === "completed" || ending === "failed") {
            // Claude reads the agent's report, and may still change something because of it.
            yield* until(
              Effect.sync(() => fake.log()),
              (entries) =>
                entries.some((entry) => entry.event === "task-reported" && entry.name === ending),
            );
            yield* runPass();
            assert.equal((yield* requestOf(task.sessionId))?.state, "pending", ending);
            assert.equal(git("rev-parse", "HEAD"), before);
            fake.signal(`${ending}-answer`, "now");
          }
          if (ending === "exited") {
            // Nobody knows how far the agent came, so Claude has to declare readiness again.
            yield* until(requestOf(task.sessionId), (found) => found?.state === "canceled");
            yield* runPass();
            assert.equal((yield* requestOf(task.sessionId))?.state, "canceled");
            assert.equal(git("rev-parse", "HEAD"), before);
            assert.equal(existsSync(task.workingDirectory), true);
          } else yield* landed(task);
          console.log(`claude-agent-${ending}-ok`);
        }).pipe(Effect.scoped);
    }).pipe(Effect.scoped, Effect.provide(backend)),
  );
  console.log("claude-backend-ok");
} finally {
  await close();
}
process.exit(0);
