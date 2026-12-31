import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  alive,
  cakeCall,
  commit,
  eventually,
  finished,
  git,
  limit,
  ready,
  startProject,
} from "./harness/merge-project";

it(
  "merges each session on its own claim until the project has a check command",
  async () => {
    const project = await startProject({ mergeBatchMinutes: 5 });
    const defaults = await project.settings();
    expect(defaults).toMatchObject({
      mergeCheckCommand: "",
      mergeBatchMinutes: 15,
      mergeBatchTriggerSessions: 5,
    });
    expect(defaults.mergeCheckTimeoutSeconds).toBeGreaterThan(0);

    await project.delegate({ Alpha: [commit("alpha", "alpha"), ready()] });
    await project.delegate({
      Beta: [commit("beta", "beta"), ready({ ...finished, validationPassed: true })],
    });
    await project.resolved("Beta");
    expect(project.subjects()).toEqual(["Add beta", "Base"]);
    expect(project.checks()).toEqual([]);

    await project.configure();
    const [refused] = await project.ask(
      cakeCall("projects.settings.update", {
        projectPath: project.main,
        changes: { mergeCheckTimeoutSeconds: 0 },
      }),
    );
    expect(refused).toContain("mergeCheckTimeoutSeconds");
    expect(await project.settings()).toMatchObject(project.batching);

    await project.enqueue({ Gamma: [commit("gamma", "gamma")] });
    expect(project.subjects()).toEqual(["Add beta", "Base"]);
    expect(await project.queue()).toContain("Waiting for 1 working session");
    await project.finishWorker();
    await project.resolved("Gamma");
    expect(project.subjects()).toEqual(["Add gamma", "Add beta", "Base"]);
    expect(project.checks()).toHaveLength(1);
  },
  limit,
);

it(
  "checks what joins within 30 minutes once, together, and moves main to that commit",
  async () => {
    const project = await startProject({ mergeBatchMinutes: 30 });
    await project.configure();
    await project.enqueue({
      Alpha: [commit("alpha", "one"), commit("alpha", "two", "Extend alpha")],
    });
    project.advance(20);
    await project.enqueue({ Beta: [commit("beta", "beta")] });
    project.advance(8);
    await project.settle();
    expect(project.checks()).toEqual([]);

    project.advance(2);
    await project.resolved("Alpha", "Beta");
    expect(project.checks()).toHaveLength(1);
    const [{ commit: checked, folder }] = project.checks() as [{ commit: string; folder: string }];
    expect(project.moves()).toEqual([checked]);
    expect(git(project.main, "rev-list", "--merges", "main")).toBe("");
    expect(project.subjects().sort()).toEqual(["Add alpha", "Add beta", "Base", "Extend alpha"]);
    expect(folder).not.toBe(project.main);
    expect(folder).not.toMatch(/\/(?:alpha|beta)-[^/]*$/);
    expect(git(project.main, "status", "--porcelain")).toBe("");
  },
  limit,
);

it(
  "runs one batch at a time and starts the next when its own timer is up",
  async () => {
    const project = await startProject();
    await project.configure();
    project.hold();
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    project.advance(10);
    await project.checkStarted(1);
    await project.enqueue({ Beta: [commit("beta", "beta")] });
    await project.release();
    await project.resolved("Alpha");
    expect(project.subjects()).toEqual(["Add alpha", "Base"]);
    await project.settle();
    expect(project.checks(), "the timer of the second batch still runs").toHaveLength(1);

    project.hold();
    project.advance(10);
    await project.checkStarted(2);
    await project.enqueue({ Gamma: [commit("gamma", "gamma")] });
    project.advance(10);
    await project.settle();
    expect(project.checks(), "the second batch still runs").toHaveLength(2);
    await project.release();
    await project.resolved("Beta", "Gamma");
    expect(project.subjects()).toEqual(["Add gamma", "Add beta", "Add alpha", "Base"]);
    expect(project.moves()).toEqual(project.checks().map((check) => check.commit));
  },
  limit,
);

it(
  "combines and checks again when main moved during the check",
  async () => {
    const project = await startProject();
    await project.configure();
    project.hold();
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    project.advance(10);
    await project.checkStarted(1);
    const direct = await project.commitToMain("notes.txt", "changed meanwhile");
    await project.release();
    await project.resolved("Alpha");
    expect(project.checks()).toHaveLength(2);
    expect(project.moves()).toEqual([direct, project.checks()[1]!.commit]);
    expect(project.subjects()).toEqual(["Add alpha", "Change notes.txt", "Base"]);
  },
  limit,
);

it(
  "keeps uncommitted files in the main checkout and waits only for files that the batch changes",
  async () => {
    const project = await startProject();
    await project.configure();
    const inMain = (file: string) => join(project.main, file);
    const status = () => git(project.main, "status", "--porcelain");
    writeFileSync(inMain("notes.txt"), "unfinished notes\n");
    writeFileSync(inMain("staged.txt"), "staged\n");
    git(project.main, "add", "staged.txt");
    writeFileSync(inMain("untracked.txt"), "untracked\n");
    const before = status();
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    project.advance(10);
    await project.resolved("Alpha");
    expect(status()).toBe(before);
    expect(readFileSync(inMain("notes.txt"), "utf8")).toBe("unfinished notes\n");

    writeFileSync(inMain("shared.txt"), "unfinished\n");
    await project.enqueue({ Beta: [commit("shared", "from beta", "Change shared")] });
    project.advance(10);
    await eventually(async () => expect(await project.queue()).toContain("shared.txt"));
    await project.settle();
    expect(project.subjects()).toEqual(["Add alpha", "Base"]);
    expect(readFileSync(inMain("shared.txt"), "utf8")).toBe("unfinished\n");
    expect(project.received).toEqual([]);

    git(project.main, "checkout", "--", "shared.txt");
    project.advance(1);
    await project.resolved("Beta");
    expect(project.subjects()).toEqual(["Change shared", "Add alpha", "Base"]);
    expect(status()).toBe(before);
  },
  limit,
);

it(
  "ends every process of a check that runs out of time, and merges nothing",
  async () => {
    // The check itself measures this, in real time.
    const project = await startProject({ mergeCheckTimeoutSeconds: 5 });
    await project.configure();
    project.hold();
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    project.advance(10);
    await eventually(() => expect(project.processes()).toHaveLength(2));
    const processes = project.processes();
    await eventually(async () => expect(await project.queue()).toContain("ran out of time"));
    expect(processes.filter(alive)).toEqual([]);
    await project.settle();
    expect(project.tip()).toBe(project.base);
  },
  limit,
);

it(
  "shows the queue in place of Project Chat and starts the batch from there",
  async () => {
    const project = await startProject({ mergeBatchMinutes: 30 });
    await project.configure();
    await project.enqueue({
      Alpha: [commit("alpha", "alpha")],
      Beta: [commit("beta", "beta")],
    });
    expect(await project.queue()).toContain("Waiting for 1 working session");
    expect(await project.queue()).toMatch(/Starts in (?:2[89]|30) minutes at the latest/);
    const [facts] = await project.ask(cakeCall("worktrees.mergeQueue"));
    expect(JSON.parse(facts!), "Project Chat sees what the user sees").toMatchObject({
      batchStart: "automatic",
      decides: true,
      sessions: [{ title: "Alpha work" }, { title: "Beta work" }],
    });
    const view = await project.openQueue();
    view.getByRole("button", { name: "Alpha work" });
    view.getByRole("button", { name: "Beta work" });
    expect(project.checks()).toEqual([]);
    project.hold();
    await project.cake.user.click(view.getByRole("button", { name: "Check and merge all" }));
    await project.checkStarted(1);
    await eventually(async () => expect(await project.queue()).toMatch(/^Merge queue.*checking/i));
    await project.release();
    await project.resolved("Alpha", "Beta");
    // The other worker is not ready, so there is nothing left in the queue.
    await screen.findByRole("button", { name: "Merge queue: Nothing is waiting" });
  },
  limit,
);

it(
  "lets Project Chat pause the queue, start a batch meanwhile and let it go on, and the open view follows",
  async () => {
    const project = await startProject();
    const { user } = project.cake;
    await project.configure();
    /** The view stays open beside its settings while Project Chat works. */
    const startsBatches = async () => {
      const button = (await project.openQueue()).getByRole("button", { name: "Settings" });
      await user.click(button);
      const settings = within(screen.getByRole("dialog", { name: "Merge queue settings" }));
      const pressed = ["Automatically", "When I start it"].filter(
        (name) => settings.getByRole("button", { name }).getAttribute("aria-pressed") === "true",
      );
      await user.click(button);
      return pressed;
    };
    const setStart = (start: string) => cakeCall("worktrees.setMergeBatchStart", { start });
    const inspect = cakeCall("worktrees.mergeQueue");
    const waiting = async () => {
      const [facts] = await project.ask(inspect);
      const { sessions, batchStart } = JSON.parse(facts!) as {
        batchStart: string;
        sessions: { sessionId: string; commit: string; title: string }[];
      };
      return {
        batchStart,
        sessions: sessions.map(({ sessionId, commit: head }) => ({ sessionId, commit: head })),
      };
    };
    expect(await startsBatches()).toEqual(["Automatically"]);

    const [paused] = await project.ask(setStart("manual"));
    expect(JSON.parse(paused!)).toEqual({ accepted: true });
    await eventually(async () => expect(await startsBatches()).toEqual(["When I start it"]));
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    project.advance(30);
    await project.settle();
    expect(project.checks()).toEqual([]);
    const [refused] = await project.askSession("Alpha", setStart("automatic"));
    expect(refused).toContain("not the project's merge manager");
    // Its new turn took the work out of the queue.
    await project.send("Alpha", ready());
    await project.queued("Alpha");

    const { batchStart, sessions } = await waiting();
    expect(batchStart).toBe("manual");
    project.hold();
    await project.ask(cakeCall("worktrees.startMergeBatch", { sessions }));
    await project.checkStarted(1);
    await eventually(async () => expect(await project.queue()).toMatch(/^Merge queue.*checking/i));
    await project.release();
    await project.resolved("Alpha");

    await project.enqueue({ Beta: [commit("beta", "beta")] });
    project.advance(30);
    await project.settle();
    expect(project.checks()).toHaveLength(1);
    await project.ask(setStart("automatic"));
    await eventually(async () => expect(await startsBatches()).toEqual(["Automatically"]));
    await project.resolved("Beta");
    expect(project.subjects()).toEqual(["Add beta", "Add alpha", "Base"]);
  },
  limit,
);
