import { Effect } from "effect";
import { expect, it } from "vitest";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { ApplicationState } from "../../../../src/services/storage/ApplicationState";
import { fresh, gate, isStopped, settled, why } from "../../../helpers/merge-queue/harness";
import { setup } from "../../../helpers/merge-queue/memory";

/** What the user and Project Chat decide about finished work: select, hold, stop, send back. */

it("checks and merges only the sessions that the user selected, and remembers the batch", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, fresh);
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, fresh);
      const beta = yield* cake.reviewed("beta");
      const gamma = yield* cake.reviewed("gamma");
      expect(yield* why(cake.user.start(beta, { ...gamma, commit: "a".repeat(40) }))).toContain(
        `now declares ${gamma.commit}`,
      );
      yield* cake.user.start(beta, gamma);
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map(([batch]) => batch?.endedAt !== undefined)),
      );
      const queue = yield* cake.pass;
      expect(queue?.sessions).toEqual([{ sessionId: "alpha", inBatch: false }]);
      expect(yield* cake.batches).toMatchObject([
        {
          startedBy: "user",
          targetBranch: "main",
          endedAt: expect.any(Number),
          sessions: [
            { sessionId: "beta", title: "beta work", outcome: "merged" },
            {
              sessionId: "gamma",
              outcome: "merged",
              landedCommit: project.main(),
            },
          ],
          checks: [{ of: "batch", result: "passed", sessionIds: ["beta", "gamma"] }],
        },
      ]);
      expect((yield* cake.batches)[0]?.checks[0]).not.toHaveProperty("estimate");
    }),
  );
  expect(project.checks()).toEqual([project.main()]);
  expect(project.subjects()).toEqual(["Work of gamma", "Work of beta", "Base"]);
});

it("runs what the user selects during a batch as the next one, with the time of the last as estimate", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, fresh);
      yield* cake.user.start(yield* cake.reviewed("gamma"));
      expect((yield* cake.pass)?.sessions).toEqual([
        { sessionId: "alpha", inBatch: true },
        { sessionId: "beta", inBatch: false },
        { sessionId: "gamma", inBatch: false, chosen: true },
      ]);
      project.release();
      yield* cake.until((item) => item?.sessions.length === 1 && item.activity === undefined);
      const [last, first] = yield* cake.batches;
      expect(last?.checks[0]?.estimate).toEqual({
        duration: (first?.checks[0]?.endedAt ?? 0) - (first?.checks[0]?.startedAt ?? 0),
        runs: 1,
      });
    }),
  );
  expect(project.subjects()).toEqual(["Work of gamma", "Work of alpha", "Base"]);
});

it("shows what the next batch takes when the user starts everything during a batch", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" });
      yield* cake.user.hold(["gamma"], true);
      yield* cake.startNow;
      expect((yield* cake.pass)?.sessions).toEqual([
        { sessionId: "alpha", inBatch: true },
        { sessionId: "beta", inBatch: false, chosen: true },
        { sessionId: "gamma", inBatch: false, held: true },
      ]);
      project.release();
      yield* cake.until((item) => item?.sessions.length === 1 && item.activity === undefined);
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
});

it("keeps held work out of batches, also a running one and after a restart, until it is released", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.user.hold(["alpha"], true);
      yield* cake.until(() => project.checks().length === 2);
      project.release();
      const queue = yield* cake.until(
        (item) => item?.sessions.length === 1 && !item.activity && !item.closing,
      );
      // Someone holds it on purpose, so that is no problem of the queue.
      expect(queue).toEqual({
        projectPaths: [project.root],
        sessions: [{ sessionId: "alpha", inBatch: false, held: true }],
      });
      expect((yield* cake.batches)[0]?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "left", reason: "Held" },
        { sessionId: "beta", outcome: "merged" },
      ]);
      expect(yield* why(cake.user.start(yield* cake.reviewed("alpha")))).toContain("Held");
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startNow;
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(project.subjects()).toEqual(["Work of beta", "Base"]);
      expect(yield* why(cake.as("beta").hold(["alpha"], false))).toContain("not the project's");
      const chat = cake.as(projectChatSessionId(project.root));
      expect((yield* chat.inspect).sessions).toMatchObject([{ status: "held", heldBy: "user" }]);
      yield* chat.hold(["alpha"], false);
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
});

it("keeps work that Project Chat holds in its place, also after a restart, until it is released", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  const reason = "Waiting for the full check of main";
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.until(() => project.checks().length === 1);
      expect(yield* cake.storage.holdLanding("alpha", chat, reason)).toBeUndefined();
      yield* cake.until(() => project.checks().length === 2);
      project.release();
      const queue = yield* cake.until(
        (item) => item?.sessions.length === 1 && !item.activity && !item.closing,
      );
      expect(queue).toEqual({
        projectPaths: [project.root],
        sessions: [{ sessionId: "alpha", inBatch: false, held: true }],
      });
      expect((yield* cake.request("alpha"))?.message).toContain(reason);
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startNow;
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(project.subjects()).toEqual(["Work of beta", "Base"]);
      expect(yield* cake.storage.releaseLanding("alpha", chat)).toEqual({
        freshReadinessRequired: false,
      });
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
});

it("lets the user release what Project Chat holds and tells that chat, but refuses other agents", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  const reason = "Waiting for the full check of main";
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      expect(yield* cake.storage.holdLanding("alpha", chat, reason)).toBeUndefined();
      yield* cake.startNow;
      for (let round = 0; round < 3; round += 1) yield* cake.pass;
      const alpha = yield* cake.reviewed("alpha");

      // The user cannot start it either while it is held, like work that a merge manager holds.
      expect(yield* why(cake.user.start(alpha))).toContain(reason);
      expect(yield* why(cake.as(chat).hold(["alpha"], false))).toContain(
        "sessions.set-landing-hold",
      );
      yield* cake.choose("manager");
      expect(yield* why(cake.as("manager").hold(["alpha"], false))).toContain(
        "only the user, or Project Chat with sessions.set-landing-hold, can release it",
      );
      expect(yield* why(cake.as("alpha").hold(["alpha"], false))).toContain("not the project's");
      expect(yield* cake.storage.releaseLanding("alpha", "manager")).toBeUndefined();
      yield* cake.choose(null);
      yield* cake.pass;
      expect(project.subjects()).toEqual(["Base"]);
      expect((yield* cake.storage.state()).passiveNotices ?? []).toEqual([]);

      yield* cake.user.hold(["alpha"], false);
      const { passiveNotices = [], coordinatorDigest = [] } = yield* cake.storage.state();
      expect(passiveNotices).toHaveLength(1);
      expect(passiveNotices[0]).toMatchObject({
        recipientSessionId: chat,
        title: "Landing hold released",
        text: expect.stringContaining(reason),
      });
      // Nothing that would wake the chat.
      expect(coordinatorDigest).toEqual([]);
      expect((yield* cake.request("alpha"))?.commit).toBe(alpha.commit);
      yield* cake.user.start(alpha);
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("keeps the reason of a hold with it, also after a restart, until it is released", async () => {
  const project = setup();
  const chatId = projectChatSessionId(project.root);
  const reason = "Waiting for the full check of main";
  const session = { sessionId: "alpha", inBatch: false, held: true };
  await project.start((cake) =>
    Effect.gen(function* () {
      const chat = cake.as(chatId);
      // So released work waits for the timer.
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { minutesAgo: 0 });
      yield* chat.hold(["alpha"], true, "Waiting for a decision");
      yield* chat.hold(["alpha"], true, reason);
      // Holding it again without a reason does not take the reason away.
      yield* chat.hold(["alpha"], true);
      const queue = yield* cake.until((item) => item?.sessions[0]?.held === true);
      expect(queue?.sessions).toEqual([{ ...session, holdReason: reason }]);
      expect(queue?.startsAt).toBeUndefined();
      expect((yield* chat.inspect).sessions[0]).toMatchObject({
        status: "held",
        reason: `Held in the merge queue: ${reason}`,
      });
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      const chat = cake.as(chatId);
      const held =
        (value: boolean) => (item: { sessions: readonly { held?: true }[] } | undefined) =>
          item?.sessions.length === 1 && (item.sessions[0]?.held === true) === value;
      expect((yield* cake.until(held(true)))?.sessions).toEqual([
        { ...session, holdReason: reason },
      ]);
      yield* chat.hold(["alpha"], false);
      expect((yield* cake.until(held(false)))?.sessions).toEqual([
        { sessionId: "alpha", inBatch: false },
      ]);
      yield* cake.user.hold(["alpha"], true);
      expect(yield* why(chat.hold(["alpha"], true, reason))).toContain("the reason is the user's");
      expect((yield* cake.until(held(true)))?.sessions).toEqual([session]);
    }),
  );
  expect(project.checks()).toEqual([]);
});

it("stops a batch on request, blames nobody, and merges the work in the next one", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      expect(yield* why(cake.user.stop)).toContain("no batch is running");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.user.stop;
      expect(yield* cake.pass).toMatchObject({ activity: "checking", stopping: true });
      const queue = yield* cake.until(isStopped);
      expect(queue).toMatchObject({
        sessions: [{ sessionId: "alpha", inBatch: false }],
        problem: { summary: "Stopped" },
      });
      expect(yield* cake.batches).toMatchObject([
        {
          sessions: [{ outcome: "left" }],
          checks: [{ result: "stopped" }],
          problem: { summary: "Stopped" },
        },
      ]);
      expect((yield* cake.storage.state()).coordinatorDigest ?? []).toEqual([]);
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(project.checks()).toHaveLength(1);
      project.release();
      yield* cake.startNow;
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("sends selected work back with a note, and checks the rest of the running batch again", async () => {
  const project = setup();
  const correcting = gate();
  project.during.prompted = () => correcting.wait;
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, fresh);
      yield* cake.user.sendBack(
        "Rename the setting.\nAnd test it.",
        yield* cake.reviewed("beta"),
        yield* cake.reviewed("gamma"),
      );
      yield* cake.until(() => project.checks().length === 2);
      expect(yield* cake.request("beta")).toMatchObject({
        returned: {
          by: "user",
          task: "Rename the setting.",
          note: "Rename the setting.\nAnd test it.",
        },
      });
      yield* cake.pass;
      expect(
        (yield* cake.work)?.workers.map(({ sessionId, role }) => [sessionId, role]).sort(),
      ).toEqual([
        ["beta", "rework"],
        ["gamma", "rework"],
      ]);
      correcting.open();
      project.release();
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({
        sessions: [
          { sessionId: "alpha", outcome: "merged" },
          { sessionId: "beta", outcome: "returned", reason: "Rename the setting.\nAnd test it." },
        ],
        checks: [
          { result: "stopped", sessionIds: ["alpha", "beta"] },
          { result: "passed", sessionIds: ["alpha"] },
        ],
      });
    }),
  );
  expect(project.prompts.map(({ sessionId }) => sessionId).sort()).toEqual(["beta", "gamma"]);
  for (const { text } of project.prompts) expect(text).toContain("The user writes:\n\nRename");
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("lets Project Chat pause the queue, start a batch meanwhile and let it go on, unless there is a merge manager", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      const chat = cake.as(projectChatSessionId(project.root));
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, fresh);
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, fresh);
      yield* cake.pass;
      expect(yield* chat.inspect).toMatchObject({
        batchStart: "automatic",
        decides: true,
      });
      yield* chat.start(yield* cake.reviewed("alpha"));
      yield* cake.until((item) => item?.sessions.length === 2 && item.activity === undefined);
      yield* chat.correct(yield* cake.reviewed("gamma"), "Test it.");
      expect(project.prompts).toMatchObject([
        { sessionId: "gamma", text: expect.stringContaining("Project Chat writes:\n\nTest it.") },
      ]);

      yield* chat.setBatchStart("manual");
      const beta = yield* cake.reviewed("beta");
      expect(yield* chat.inspect).toMatchObject({ batchStart: "manual", decides: true });
      for (const outsider of ["beta", "worker"])
        for (const start of ["automatic", "manual"] as const)
          expect(yield* why(cake.as(outsider).setBatchStart(start))).toContain(
            "not the project's merge manager",
          );
      expect(yield* why(cake.as("worker").start(beta))).toContain(
        "not the project's merge manager",
      );
      yield* chat.start(beta);
      yield* cake.until(settled);

      yield* cake.join("delta", { "delta.txt": "delta\n" });
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(project.checks()).toHaveLength(2);
      yield* chat.setBatchStart("automatic");
      expect(yield* chat.inspect).toMatchObject({ batchStart: "automatic" });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({ startedBy: "timer" });

      // With a merge manager, Project Chat only looks.
      yield* chat.setBatchStart("manual");
      project.manage("manager");
      yield* cake.join("epsilon", { "epsilon.txt": "epsilon\n" });
      const epsilon = yield* cake.reviewed("epsilon");
      expect(yield* chat.inspect).toMatchObject({ decides: false });
      for (const call of [
        chat.stop,
        Effect.asVoid(chat.start(epsilon)),
        chat.setBatchStart("automatic"),
        chat.hold(["epsilon"], true),
        chat.correct(epsilon, "Change it"),
      ])
        expect(yield* why(call)).toContain("as merge manager");
      const manager = cake.as("manager");
      yield* manager.start(epsilon);
      yield* cake.until(settled);
      yield* manager.setBatchStart("automatic");
      expect(yield* manager.inspect).toMatchObject({ batchStart: "automatic" });
    }),
  );
  expect(project.subjects()).toEqual([
    "Work of epsilon",
    "Work of delta",
    "Work of beta",
    "Work of alpha",
    "Base",
  ]);
});

it("lets Project Chat choose the next batch while one runs, and the user choose another", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      const chat = cake.as(projectChatSessionId(project.root));
      yield* chat.setBatchStart("manual");
      for (const name of ["alpha", "beta", "gamma", "delta"])
        yield* cake.join(name, { [`${name}.txt`]: `${name}\n` }, fresh);
      const alpha = yield* cake.reviewed("alpha");
      const beta = yield* cake.reviewed("beta");
      const gamma = yield* cake.reviewed("gamma");
      yield* chat.start(alpha);
      yield* cake.until(() => project.checks().length === 1);
      expect(yield* why(chat.start(alpha, beta))).toContain("in the running batch");

      const chosen = Effect.map(cake.pass, (queue) =>
        queue?.sessions.flatMap((item) => (item.chosen ? [item.sessionId] : [])),
      );
      yield* chat.start(beta);
      expect(yield* chosen).toEqual(["beta"]);
      yield* chat.start(beta, gamma);
      expect(yield* chosen).toEqual(["beta", "gamma"]);
      yield* cake.user.start(gamma);
      expect(yield* chosen).toEqual(["gamma"]);
      expect(yield* why(chat.start(beta))).toContain("the user chose the next batch");

      project.release();
      yield* cake.until((queue) => queue?.sessions.length === 2 && !queue.activity);
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect((yield* cake.batches).map(({ startedBy }) => startedBy)).toEqual([
        "user",
        "project-chat",
      ]);
      // Work on hold can go back too.
      yield* cake.user.hold(["delta"], true);
      yield* chat.correct(yield* cake.reviewed("delta"), "Test it.");
      expect(project.prompts).toMatchObject([{ sessionId: "delta" }]);
    }),
  );
  expect(project.subjects()).toEqual(["Work of gamma", "Work of alpha", "Base"]);
});

it("changes when batches start without touching Auto-merge, also before there is a queue", async () => {
  const project = setup({ mergeCheckCommand: "" });
  project.autoMerge(false);
  await project.start((cake) =>
    Effect.gen(function* () {
      const chat = cake.as(projectChatSessionId(project.root));
      for (const start of ["manual", "automatic"] as const) {
        yield* chat.setBatchStart(start);
        expect(yield* chat.inspect).toMatchObject({ batchStart: start });
        const { projects } = (yield* ApplicationState).snapshot();
        expect(projects[0]).toMatchObject({
          autoMergeEnabled: false,
          settings: { mergeBatchStart: start },
        });
      }
    }),
  );
});

it("tells finished work that Cake lands or somebody holds from work that waits for the user", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      const passed = Effect.andThen(cake.pass, cake.landing("alpha"));
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { minutesAgo: 0 });
      expect(yield* passed, "its timer runs").toBe("underway");

      yield* cake.startBatches("manual");
      expect(yield* passed).toBe("waits-for-start");
      yield* cake.user.hold(["alpha"], true);
      expect(yield* passed, "held in the queue").toBe("underway");
      yield* cake.user.hold(["alpha"], false);
      yield* cake.storage.holdLanding("alpha", chat, "Waiting for the full check of main");
      expect(yield* passed, "held by Project Chat").toBe("underway");
      yield* cake.storage.releaseLanding("alpha", chat);
      expect(yield* passed).toBe("waits-for-start");

      yield* cake.user.start(yield* cake.reviewed("alpha"));
      expect(yield* passed, "chosen for the next batch").toBe("underway");
      yield* cake.until(() => project.checks().length === 1);
      expect(yield* passed, "in the running batch").toBe("underway");
      yield* cake.user.stop;
      yield* cake.until((queue) => queue?.activity === undefined);
      expect(yield* passed).toBe("waits-for-start");
      yield* cake.startBatches("automatic");
      expect(yield* passed, "no timer takes what the user stopped").toBe("stopped");

      project.release();
      yield* cake.startNow;
      yield* cake.until(settled);
      expect(yield* cake.landing("alpha")).toBeUndefined();

      yield* cake.join("beta", { "shared.txt": "from beta\n" });
      project.commit("Conflict", { "shared.txt": "from main\n" });
      yield* cake.until(() =>
        Effect.map(cake.request("beta"), (request) => request?.state === "failed"),
      );
      expect(project.prompts).toMatchObject([{ sessionId: "beta" }]);
      expect(yield* cake.landing("beta")).toBe("failed");
      expect(yield* cake.landing("never declared"), "nothing to land").toBeUndefined();
    }),
  );
});
