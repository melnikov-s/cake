import { expect, it } from "vitest";
import { cakeCall, commit, eventually, limit, startProject } from "./harness/merge-project";

it(
  "runs the agent of a failed batch on the project's model, else the one for all, and never on another",
  async () => {
    const project = await startProject({}, "BROKEN");
    const { agent } = project;
    const model = (modelId: string) => ({
      source: "model",
      model: { provider: "fixture", modelId, thinkingLevel: "off" },
    });
    const forAll = (value: object) =>
      cakeCall("settings.update", { key: "models.mergeQueue", value });
    const forProject = (mergeQueueModel: object | null) =>
      cakeCall("projects.settings.update", {
        projectPath: project.main,
        changes: { mergeQueueModel },
      });
    const giveUp = cakeCall("worktrees.stopMergeBatch", { reason: "Main itself is BROKEN." });
    const stopped = (summary: string) =>
      eventually(async () => expect(await project.queue()).toContain(summary));
    /** Changes a setting, starts the stopped batch again and returns the models of its agent. */
    const restart = async (...changes: Parameters<typeof project.ask>) => {
      agent.models = [];
      const results = await project.ask(...changes, cakeCall("worktrees.restartMergeQueue"));
      for (const result of results.slice(0, -1))
        expect(JSON.parse(result)).toMatchObject({ ok: true });
      expect(JSON.parse(results.at(-1)!)).toEqual({ sessionIds: [expect.any(String)] });
    };
    const agentsAsked = (count: number) =>
      eventually(() => expect(agent.asked).toHaveLength(count));

    await project.configure();
    agent.plan = () => [giveUp];
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    project.advance(10);
    await agentsAsked(1);
    await stopped("The agent stopped the batch");
    expect(new Set(agent.models)).toEqual(new Set(["fixture-model"]));

    // A change while the agent works is for the next one.
    agent.plan = () => [
      cakeCall("project.settings.update", { changes: { mergeQueueModel: model("other") } }),
      giveUp,
    ];
    await restart(forAll(model("strong")));
    await agentsAsked(2);
    await stopped("The agent stopped the batch");
    expect(new Set(agent.models)).toEqual(new Set(["strong"]));
    expect(agent.models.length).toBeGreaterThan(1);
    expect(await project.settings()).toMatchObject({ mergeQueueModel: model("other") });

    agent.plan = () => [giveUp];
    await restart();
    await agentsAsked(3);
    await stopped("The agent stopped the batch");
    expect(new Set(agent.models)).toEqual(new Set(["other"]));

    await restart(forProject(model("gone")));
    await stopped("No agent could start");
    const queue = await project.queue();
    expect(queue).toContain("fixture/gone");
    expect(queue).toContain("Cake did not switch to another model");
    expect(queue).toContain("Project settings → Merge queue → Agent model");
    expect(agent.models).toEqual([]);

    // An integration that is off, with its default model.
    await restart(
      forProject({ source: "model", model: { integration: "cake.claude", thinkingLevel: "off" } }),
    );
    await eventually(async () =>
      expect(await project.queue()).toMatch(/Claude.*Cake did not switch to another model/s),
    );
    expect(agent.asked).toHaveLength(3);

    await restart(forProject(null));
    await agentsAsked(4);
    await stopped("The agent stopped the batch");
    expect(new Set(agent.models)).toEqual(new Set(["strong"]));
    expect(project.tip()).toBe(project.base);
  },
  limit,
);
