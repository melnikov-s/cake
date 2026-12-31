import { screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { cakeCall, commit, eventually, limit, ready, startProject } from "./harness/merge-project";

/** What the composer of Project Chat recommends, and what its agent reads about the same. */
const recommendationsOf = (project: Awaited<ReturnType<typeof startProject>>) => {
  const shown = () => screen.queryByRole("group", { name: "Next to-do" })?.textContent ?? "";
  const order = async () => {
    const [result] = await project.ask(cakeCall("todos.recommend"));
    return (JSON.parse(result!) as { order: { title: string; reason: string }[] }).order.map(
      ({ title, reason }) => `${title}: ${reason}`,
    );
  };
  return {
    /** The chat is about the to-do it delegated last, which its composer never recommends. */
    changeSubject: () => project.ask(cakeCall("memory.set-subject", { newTopic: "Lunch" })),
    shows: async (title: string, reason: string) => {
      expect(await order()).toEqual([`${title}: ${reason}`]);
      await eventually(() => {
        expect(shown()).toContain(title);
        expect(shown()).toContain(reason);
      });
    },
    showsNothing: async () => {
      expect(await order()).toEqual([]);
      await eventually(() => expect(shown()).toBe(""));
    },
  };
};
const workEnded = "Its linked work has ended.";

it(
  "recommends no to-do whose finished work waits in the queue, is held there or is in a batch",
  async () => {
    const project = await startProject();
    const recommendation = recommendationsOf(project);
    await project.configure();
    await project.delegate({ Alpha: [] }, "notification");
    await project.settle();
    await recommendation.changeSubject();
    // Nothing to land, so only the user can go on with it.
    await recommendation.shows("Alpha work", workEnded);

    await project.send("Alpha", commit("alpha", "alpha"), ready());
    await project.queued("Alpha");
    await recommendation.showsNothing();

    const hold = (held: boolean) =>
      cakeCall("worktrees.holdMergeWork", { sessionIds: [project.id("Alpha")], held });
    await project.ask(hold(true));
    project.advance(20);
    await project.settle();
    expect(project.checks()).toEqual([]);
    await recommendation.showsNothing();

    project.hold();
    await project.ask(hold(false));
    await project.checkStarted(1);
    await recommendation.showsNothing();
    await project.release();
    await project.resolved("Alpha");
  },
  limit,
);

it(
  "recommends finished work again once only the user can start its batch, or it came back unrepaired",
  async () => {
    const project = await startProject();
    const recommendation = recommendationsOf(project);
    await project.configure();
    await project.ask(cakeCall("worktrees.setMergeBatchStart", { start: "manual" }));
    await project.enqueue({ Alpha: [commit("alpha", "BROKEN")] });
    await recommendation.changeSubject();
    await recommendation.shows(
      "Alpha work",
      "Its finished work waits in the merge queue, and only you start batches.",
    );

    project.agent.plan = (text) => [
      cakeCall("worktrees.requestCorrection", {
        ...project.reviewed("Alpha", text),
        instructions: "Use another word.",
      }),
    ];
    const view = await project.openQueue();
    await project.cake.user.click(view.getByRole("button", { name: "Check and merge all" }));
    await eventually(() => expect(project.received).toMatchObject([{ session: "Alpha" }]));
    await project.open();
    // Cake asks once. After that the to-do is one of many again.
    const clear = await eventually(() => {
      const button = screen.getByRole("button", { name: "Clear attention: Alpha work" });
      // It ignores clicks shortly after it appears.
      expect(button.ariaDisabled).not.toBe("true");
      return button;
    });
    await project.cake.user.click(clear);
    await waitFor(() => expect(clear.isConnected).toBe(false));
    await recommendation.shows("Alpha work", "Its finished work could not be merged.");
    expect(project.subjects()).toEqual(["Base"]);
  },
  limit,
);
