import { existsSync } from "node:fs";
import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { system } from "./harness/electron";
import { bash, cakeCall, commit, eventually, limit, startProject } from "./harness/merge-project";

it(
  "lets the session that the user chose review, start and return work with its own tools",
  async () => {
    const project = await startProject();
    const { user } = project.cake;
    await project.configure();
    await project.delegate({ Manager: [] });
    await project.enqueue({
      Alpha: [commit("alpha", "alpha")],
      Beta: [commit("beta", "BROKEN")],
      Gamma: [commit("gamma", "gamma")],
    });
    const inspect = cakeCall("worktrees.mergeQueue");
    const [refused] = await project.askSession("Manager", inspect);
    expect(refused).toContain("Only the user can choose one");

    system.menuChoices.push("Project Settings…");
    await user.pointer({
      keys: "[MouseRight]",
      target: screen.getByRole("button", { name: "Open Project Chat for project" }),
    });
    const settings = within(await screen.findByRole("dialog", { name: "project settings" }));
    await user.selectOptions(
      settings.getByRole("combobox", { name: "Merge manager" }),
      settings.getByRole("option", { name: "Manager work" }),
    );
    await user.click(settings.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    project.advance(40);
    await project.settle();
    expect(project.checks(), "the timer decides nothing any more").toEqual([]);
    const queueSettings = (await project.openQueue()).getByRole("button", { name: "Settings" });
    await user.click(queueSettings);
    expect(screen.getByRole("dialog", { name: "Merge queue settings" }).textContent).toContain(
      "Manager work decides what merges and when.",
    );
    await user.click(queueSettings);

    const [before] = await project.askSession("Manager", inspect);
    const { sessions } = JSON.parse(before!) as {
      sessions: { sessionId: string; title: string; commit: string; worktreePath: string }[];
    };
    expect(sessions).toMatchObject(
      ["Alpha", "Beta", "Gamma"].map((name) => ({
        title: `${name} work`,
        status: "waiting",
        validationClaimed: false,
      })),
    );
    const [alpha, beta] = sessions.map(({ sessionId, commit: head }) => ({
      sessionId,
      commit: head,
    }));
    const [diff] = await project.askSession(
      "Manager",
      bash(`git -C '${sessions[1]!.worktreePath}' diff main...${beta!.commit}`),
    );
    expect(diff).toContain("+BROKEN");

    for (const removal of await project.ask(
      cakeCall("projects.remove", { path: project.main }),
      cakeCall("projects.remove", { path: project.main, deleteSessions: true }),
    ))
      expect(removal).toContain("only the user can remove it");
    const [after] = await project.askSession("Manager", inspect);
    // Who is at work changes with every turn, also with that of the manager itself.
    const withoutWorkers = (queue: string) => ({ ...JSON.parse(queue), work: undefined });
    expect(withoutWorkers(after!), "the manager keeps its role and the work its readiness").toEqual(
      withoutWorkers(before!),
    );
    for (const { worktreePath } of sessions) expect(existsSync(worktreePath)).toBe(true);

    const refusals = await project.askSession(
      "Manager",
      cakeCall("worktrees.startMergeBatch", {
        sessions: [{ ...alpha, commit: alpha!.commit.slice(0, 12) }],
      }),
      cakeCall("worktrees.merge"),
      cakeCall("project.settings.update", { changes: { mergeCheckCommand: "true" } }),
    );
    expect(refusals[0]).toContain("full commit ID");
    expect(refusals[1]).toContain("decides what merges, so agents cannot merge directly");
    expect(refusals[2]).toContain("only the user can change mergeCheckCommand");
    for (const answer of await project.ask(
      cakeCall("worktrees.merge", { sessionId: alpha!.sessionId }),
      cakeCall("worktrees.merge-and-resolve", { sessionId: alpha!.sessionId }),
    ))
      expect(answer).toContain("decides what merges, so agents cannot merge directly");
    const [weakened] = await project.ask(
      cakeCall("projects.settings.update", {
        projectPath: project.main,
        changes: { mergeCheckCommand: "true" },
      }),
    );
    expect(weakened).toContain("only the user can change mergeCheckCommand");
    expect(await project.settings()).toMatchObject(project.batching);
    expect(project.subjects()).toEqual(["Base"]);

    const start = cakeCall("worktrees.startMergeBatch", { sessions: [alpha, beta] });
    const [accepted, second] = await project.askSession("Manager", start, start);
    expect(JSON.parse(accepted!)).toMatchObject({ batchId: expect.any(String) });
    expect(second).toContain("Nothing started");
    const received = (name: string) =>
      project.received.filter(({ session }) => session === name).map(({ text }) => text);
    await eventually(() =>
      expect(received("Manager").at(-1)).toContain("Last line: this is BROKEN"),
    );
    expect(project.subjects()).toEqual(["Base"]);
    expect(received("Manager").at(-1)).toContain("Briefly explain");
    await project.askSession(
      "Manager",
      cakeCall("worktrees.runMergeCommand", {
        sessions: [alpha],
        command: "git log -1 --format=%s",
      }),
    );
    await eventually(() => expect(received("Manager").at(-1)).toContain("Add alpha"));
    expect(project.subjects()).toEqual(["Base"]);
    expect(received("Beta"), "only the manager sends work back").toHaveLength(0);

    await project.askSession(
      "Manager",
      cakeCall("worktrees.requestCorrection", {
        ...beta,
        instructions: "Write a word that passes.",
      }),
    );
    await eventually(() => expect(received("Beta")).toHaveLength(1));
    expect(received("Beta")[0]).toContain("Write a word that passes.");
    await project.askSession(
      "Manager",
      cakeCall("worktrees.startMergeBatch", { sessions: [alpha] }),
    );
    await project.resolved("Alpha");
    await project.settle();
    expect(await project.queue()).toContain("Gamma work");
    expect(project.subjects()).toEqual(["Add alpha", "Base"]);

    await project.ask(
      cakeCall("sessions.resolve", {
        targets: [{ kind: "project", sessionId: project.id("Manager") }],
        resolved: true,
      }),
    );
    await eventually(async () =>
      expect(await project.queue()).toContain("cannot decide any more: it is resolved"),
    );
    project.advance(40);
    await project.settle();
    expect(project.subjects()).toEqual(["Add alpha", "Base"]);

    system.menuChoices.push("Remove Project…");
    await user.pointer({
      keys: "[MouseRight]",
      target: screen.getByRole("button", { name: "Open Project Chat for project" }),
    });
    const removal = within(await screen.findByRole("alertdialog", { name: "Remove project?" }));
    await user.click(removal.getByRole("button", { name: "Remove only" }));
    await eventually(() =>
      expect(screen.queryByRole("button", { name: "Open Project Chat for project" })).toBeNull(),
    );
  },
  limit,
);
