import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { installFakeClaude } from "../helpers/fakeClaude";
import {
  bash,
  cakeCall,
  commit,
  eventually,
  git,
  limit,
  ready,
  startProject,
} from "./harness/merge-project";

it(
  "returns a conflicting branch, and its agent prunes and returns a failing one and merges the others",
  async () => {
    const project = await startProject();
    await project.configure();
    await project.enqueue({
      Alpha: [commit("alpha", "alpha")],
      Beta: [commit("beta", "BROKEN")],
      Gamma: [commit("shared", "from gamma", "Change shared")],
      Delta: [commit("delta", "delta")],
    });
    await project.delegate({ Outside: [] });
    project.agent.plan = (text) => {
      const combined = /without any repair: (\w+)/.exec(text)?.[1];
      return [
        cakeCall("sessions.tool-prune", { sessionId: project.id("Beta") }),
        cakeCall("sessions.tool-prune", { sessionId: project.id("Outside") }),
        cakeCall("worktrees.requestCorrection", {
          ...project.reviewed("Beta", text),
          instructions: "The check finds a word that it forbids.",
        }),
        cakeCall("worktrees.startMergeBatch", {
          sessions: [project.reviewed("Alpha", text), project.reviewed("Delta", text)],
          recheck: {
            commit: combined,
            steps: [{ step: project.batching.mergeCheckCommand, run: "all" }],
          },
        }),
      ];
    };
    const before = await project.commitToMain("shared.txt", "from main");
    project.advance(10);
    await project.resolved("Alpha", "Delta");
    await eventually(() => expect(project.received).toHaveLength(3));
    const evidence = (session: string) =>
      project.received.find((message) => message.session === session)!.text;
    expect(evidence("Gamma")).toContain("shared.txt");
    // The pruned session does not show its first message in the form that names its task.
    const corrections = project.received.filter(({ text }) =>
      text.includes("The check finds a word that it forbids."),
    );
    expect(corrections).toHaveLength(1);
    expect(corrections[0]?.text).toContain("Rebase onto the current main");
    const [pruned, refused] = project.agent.results.map((result) => JSON.parse(result));
    expect(pruned).toMatchObject({ ok: true, results: [{ status: "compacted" }] });
    expect(refused).toMatchObject({ ok: false, results: [{ status: "unauthorized" }] });
    expect(project.agent.asked).toHaveLength(1);
    const [handover = ""] = project.agent.asked;
    expect(handover).toContain("Last line: this is BROKEN");
    expect(handover).not.toContain("First line of the check");
    expect(handover).toContain("can be tool-pruned");
    const output = handover
      .match(/\/[^\s`'")]+/g)!
      .map((path) => path.replace(/[.,:;]$/, ""))
      .find((path) => existsSync(path) && path.startsWith(project.cake.folders.home));
    expect(readFileSync(output!, "utf8")).toContain("First line of the check");

    const [direct, ...merged] = project.moves();
    expect(direct).toBe(before);
    expect(project.passed()).toEqual(expect.arrayContaining(merged));
    expect(project.subjects().sort()).toEqual([
      "Add alpha",
      "Add delta",
      "Base",
      "Change shared.txt",
    ]);
  },
  limit,
);

it(
  "wakes Project Chat when the agent of a batch gives up, and goes on when it says so",
  async () => {
    const project = await startProject({}, "BROKEN");
    await project.configure();
    await project.enqueue({
      Alpha: [commit("alpha", "alpha")],
      Beta: [commit("beta", "beta")],
    });
    project.agent.plan = () => [
      cakeCall("worktrees.stopMergeBatch", { reason: "Main itself is BROKEN." }),
    ];
    project.advance(10);
    await eventually(async () =>
      expect(await project.queue()).toContain("The agent stopped the batch"),
    );
    expect(project.checks()).toHaveLength(1);
    expect(project.tip()).toBe(project.base);
    expect(project.received).toEqual([]);

    // Nobody writes to Project Chat, because a message would take the notice along.
    await eventually(() => {
      project.advance(1);
      expect(project.received).toHaveLength(1);
    });
    const [{ session, text } = { session: "", text: "" }] = project.received;
    expect(session).toBe("Project Chat");
    expect(text).toContain("The merge queue stopped: The agent stopped the batch");
    expect(text).toContain("Main itself is BROKEN.");
    for (const name of ["Alpha", "Beta"]) expect(text).toContain(`${name} work`);
    expect(text).toContain("Cake gave this batch to session");
    await project.resolvedAs("Repair the merge batch of 2 sessions");

    await project.commitToMain("shared.txt", "repaired");
    const [restarted, again] = await project.ask(
      cakeCall("worktrees.restartMergeQueue"),
      cakeCall("worktrees.restartMergeQueue"),
    );
    expect(JSON.parse(restarted!)).toEqual({
      sessionIds: [expect.any(String), expect.any(String)],
    });
    expect(again).toContain("Nothing started");
    await project.resolved("Alpha", "Beta");
    expect(project.passed()).toContain(project.tip());
  },
  limit,
);

it(
  "leaves out a session that gets a message while it waits or is checked, until it finishes",
  async () => {
    const project = await startProject();
    await project.configure();
    await project.enqueue({
      Alpha: [commit("alpha", "alpha")],
      Beta: [commit("beta", "beta")],
      Gamma: [commit("gamma", "gamma")],
    });
    const left = (name: string) =>
      eventually(async () => expect(await project.queue()).not.toContain(`${name} work`));
    const work = (name: string) => [
      bash(`while [ ! -e '${project.at("continue")}' ]; do sleep 0.05; done`),
      commit(name, `more ${name}`, `Extend ${name}`),
      ready(),
    ];
    await project.send("Alpha", ...work("alpha"));
    await left("Alpha");
    project.hold();
    project.advance(10);
    await project.checkStarted(1);
    await project.send("Beta", ...work("beta"));
    await left("Beta");
    await project.release();
    await project.resolved("Gamma");
    expect(project.subjects()).toEqual(["Add gamma", "Base"]);
    expect(project.passed()).toContain(project.tip());

    writeFileSync(project.at("continue"), "");
    await project.queued("Alpha", "Beta");
    project.advance(10);
    await project.resolved("Alpha", "Beta");
    expect(project.subjects().slice(0, 4).sort()).toEqual([
      "Add alpha",
      "Add beta",
      "Extend alpha",
      "Extend beta",
    ]);
    expect(project.moves()).toHaveLength(2);
  },
  limit,
);

it(
  "closes the agent that a usage limit stopped while a message waits for it, and keeps its edits",
  async () => {
    let fake!: ReturnType<typeof installFakeClaude>;
    const claude = { integration: "cake.claude", thinkingLevel: "off" };
    const project = await startProject(
      { mergeQueueModel: { source: "model", model: claude } },
      "BROKEN",
      async ({ home, state }) => {
        await mkdir(state, { recursive: true });
        await writeFile(
          join(state, "builtin-integrations.json"),
          JSON.stringify({ version: 1, enabled: ["cake.claude"] }),
        );
        fake = installFakeClaude(home);
        // Restored with the rest of the environment when the test finishes.
        Object.assign(process.env, fake.env);
      },
    );
    await project.configure();
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    project.advance(10);

    // The result of its command arrives during its turn, so it has to wait for the next one.
    const intents = join(project.cake.folders.state, "recovery-intents");
    await eventually(() =>
      expect(
        readdirSync(intents).map((name) => readFileSync(join(intents, name), "utf8")),
      ).toContainEqual(expect.stringContaining("Result of your command")),
    );
    fake.signal("limit", "now");

    await eventually(async () => expect(await project.queue()).toContain("The agent failed"));
    await project.resolvedAs("Repair the merge batch of 1 session");
    const worktrees = git(project.main, "worktree", "list", "--porcelain");
    const folder = /^worktree (.*merge-repair.*)$/m.exec(worktrees)?.[1];
    expect(git(folder!, "status", "--porcelain")).toBe("?? repair.txt");
    expect(project.tip()).toBe(project.base);
  },
  limit,
);
