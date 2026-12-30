import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import type {
  IntegrationEvent,
  IntegrationHost,
  IntegrationTool,
} from "../../../../src/integration-sdk";
import scripted from "../../../fixtures/scripted-integration";

const resources = async () => ({ instructions: "Scripted host" });
/** This agent reads data only, like integrations written before `call` existed. */
const dataTool = (execute: IntegrationTool["execute"]): IntegrationTool => ({
  name: "cake",
  description: "",
  parameters: {},
  execute,
  async call() {
    throw new Error("The scripted agent uses execute");
  },
});

async function setup(host: IntegrationHost = { resources }) {
  const directory = await mkdtemp(join(tmpdir(), "scripted-native-"));
  vi.stubEnv("CAKE_SCRIPTED_DIRECTORY", directory);
  const request = { workingDirectory: directory, sessionId: "legacy:opaque:id" };
  const nativeRef = await scripted.create!(request);
  const events: IntegrationEvent[] = [];
  const binding = { ...request, integrationId: scripted.id, nativeRef };
  const open = () => scripted.open({ ...binding, host, emit: (event) => events.push(event) });
  return {
    events,
    open,
    binding,
    async [Symbol.asyncDispose]() {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

it("refreshes host instructions and skills for each new input", async () => {
  let instructions = "first";
  await using fixture = await setup({
    resources: async () => ({
      instructions,
      skills: [{ name: "fixture", description: "", path: "fixture.md" }],
    }),
  });
  const session = await fixture.open();
  for (const turnId of ["one", "two"]) {
    await session.submit({ delivery: "prompt", text: "Describe host resources", turnId });
    await vi.waitFor(() =>
      expect(fixture.events).toContainEqual(expect.objectContaining({ type: "settled", turnId })),
    );
    expect((await session.snapshot()).messages.at(-1)?.text).toBe(
      `${instructions.length} instruction characters, 1 skills`,
    );
    instructions = "second";
  }
  await session.close();
});

it("reattaches to the same partial answer, stops once and never replays a canceled turn", async () => {
  await using fixture = await setup();
  const first = await fixture.open();
  const input = { delivery: "prompt", text: "Hold this turn", turnId: "hold" } as const;
  await first.submit(input);
  await vi.waitFor(async () =>
    expect((await first.snapshot()).messages.at(-1)?.text).toBe("Partial scripted response"),
  );
  await first.close();
  const next = await fixture.open();
  expect(await next.snapshot()).toMatchObject({ streaming: true, activeTurnIds: ["hold"] });
  await expect(next.submit({ ...input, turnId: "unsupported", delivery: "steer" })).rejects.toThrow(
    "Only prompt",
  );
  await next.stop();
  await next.stop();
  await next.close();
  const last = await fixture.open();
  await last.submit(input);
  expect(await last.receipt!(input.turnId)).toBe("canceled");
  expect(await last.snapshot()).toMatchObject({
    streaming: false,
    messages: [{ role: "user" }, { role: "assistant" }],
  });
  expect(fixture.events.filter((event) => event.type === "settled")).toEqual([
    { type: "settled", turnId: "hold", outcome: "aborted" },
  ]);
  await last.close();
});

it("close before the deferred reply cannot resurrect a stopped turn on another handle", async () => {
  await using fixture = await setup();
  const first = await fixture.open();
  await first.submit({ delivery: "prompt", text: "Hold this turn", turnId: "hold" });
  await first.close();
  const next = await fixture.open();
  await next.stop();
  await next.close();
  await setImmediate();
  const { binding } = fixture;
  expect(await scripted.history!.inspect(binding, binding.workingDirectory)).toMatchObject({
    streaming: false,
    activeTurnIds: [],
    messages: [{ role: "user" }],
  });
  expect(await scripted.history!.receipt!(binding, binding.workingDirectory, "hold")).toBe(
    "canceled",
  );
});

it("a tool result returning after close cannot overwrite a stop on the new handle", async () => {
  const tool = Promise.withResolvers<string>();
  const execute = vi.fn(() => tool.promise);
  await using fixture = await setup({
    resources,
    tools: [dataTool(execute)],
  });
  const first = await fixture.open();
  await first.submit({ delivery: "prompt", text: "Delegate to Pi", turnId: "tool" });
  await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
  await first.close();
  const next = await fixture.open();
  await next.stop();
  tool.resolve("accepted");
  await setImmediate();
  expect(await next.receipt!("tool")).toBe("canceled");
  expect(fixture.events.filter((event) => event.type === "settled")).toEqual([
    { type: "settled", turnId: "tool", outcome: "aborted" },
  ]);
  await next.close();
});

it("a repeated admission invokes the scoped Cake tool once and exposes its cold receipt", async () => {
  const execute = vi.fn(async () => ({ launch: { status: "accepted" } }));
  const readResources = vi.fn(resources);
  await using fixture = await setup({
    resources: readResources,
    tools: [dataTool(execute)],
  });
  const session = await fixture.open();
  expect(readResources).not.toHaveBeenCalled();
  const input = { turnId: "request", delivery: "prompt", text: "Delegate to Pi" } as const;
  await session.submit(input);
  await vi.waitFor(() =>
    expect(fixture.events).toContainEqual({
      type: "settled",
      turnId: "request",
      outcome: "complete",
      result: "Requested Pi worker",
    }),
  );
  await session.close();
  const { binding } = fixture;
  expect(await scripted.history!.receipt!(binding, binding.workingDirectory, input.turnId)).toBe(
    "consumed",
  );
  const next = await fixture.open();
  await next.submit(input);
  await next.close();
  expect(readResources).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ command: "sessions.create-child" }),
  );
  expect(
    (await scripted.history!.inspect(binding, binding.workingDirectory))?.messages,
  ).toHaveLength(2);
});
