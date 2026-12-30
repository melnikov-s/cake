import { expect, it } from "vitest";
import { alive, commit, eventually, git, limit, startProject } from "./harness/merge-project";

it(
  "keeps a check running while Cake is closed, and merges what it passed",
  async () => {
    const project = await startProject();
    await project.configure();
    project.hold();
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    project.advance(10);
    await eventually(() => expect(project.processes()).toHaveLength(2));
    const processes = project.processes();
    await project.cake.restart(async () => {
      expect(processes.filter(alive)).toEqual(processes);
      expect(project.tip()).toBe(project.base);
    });
    await project.open();
    await eventually(async () => expect(await project.queue()).toMatch(/checking/i));
    expect(processes.filter(alive)).toEqual(processes);
    await project.release();
    await project.resolved("Alpha");
    expect(project.checks()).toHaveLength(1);
    expect(project.passed()).toEqual([project.tip()]);
  },
  limit,
);

it.each(["while the batch waits", "during the check", "before main moves", "after main moved"])(
  "loses no session and merges nothing twice after a crash %s",
  async (moment) => {
    const project = await startProject();
    await project.configure();
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    if (moment === "while the batch waits") project.snapshot();
    else if (moment === "during the check") {
      project.hold();
      project.advance(10);
      await project.checkStarted(1);
      // The shell records the start before it reads the hold. Wait for both live PIDs so
      // the snapshot really captures a running check, not just its launch.
      await eventually(() => expect(project.processes().filter(alive)).toHaveLength(2));
      project.snapshot();
      await project.release();
      // Restore the mid-check snapshot only once the original check is done reading its checkout.
      // Otherwise crash() can delete it under the final git rev-parse and record an empty pass.
      await eventually(() => expect(project.passed()).toEqual([project.checks()[0]!.commit]));
    } else {
      const copied = await project.snapshotWhenMainIs(
        moment === "before main moves" ? "prepared" : "committed",
      );
      project.advance(10);
      await copied();
    }
    // The captured disk, not the live checkout, defines the crash instant. Never replace
    // the checkout under the original check, Git hooks, or the final publication.
    if (moment !== "while the batch waits") await project.resolved("Alpha");
    const moved = moment === "after main moved";
    let checksBefore = 0;
    await project.crash(() => {
      checksBefore = project.checks().length;
      expect(project.subjects()).toEqual(moved ? ["Add alpha", "Base"] : ["Base"]);
    });

    project.advance(10);
    await project.resolved("Alpha");
    await project.settle();
    expect(project.subjects()).toEqual(["Add alpha", "Base"]);
    expect(project.moves()).toHaveLength(1);
    expect(project.passed()).toContain(project.tip());
    expect(git(project.main, "status", "--porcelain")).toBe("");
    // Only the session still working at the crash needs recovery, never the queued one.
    await eventually(() =>
      expect(project.received).toEqual([
        { session: "Worker", text: expect.stringContaining("Cake interrupted this task") },
      ]),
    );
    if (moved) expect(project.checks()).toHaveLength(checksBefore);
  },
  limit,
);
