import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import codex from "../../../../src/services/integrations/builtin/codex/adapter";
import type { FakeCodexState } from "../../../fixtures/fake-codex";
import { codexAccount, installFakeCodex } from "../../../helpers/fakeCodex";

async function setup(state: Partial<FakeCodexState> = {}, executable = "codex") {
  const root = await mkdtemp(join(tmpdir(), "codex-images-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const fake = installFakeCodex(join(root, "codex"), {
    account: codexAccount,
    version: "0.180.0",
    ...state,
  });
  const plugin = codex({
    HOME: root,
    PATH: process.env.PATH,
    CAKE_CODEX_EXECUTABLE: join(root, executable),
  });
  await plugin.initialize?.({ dataDir: root });
  const images = plugin.images!;
  const make = (prompt: string, signal = new AbortController().signal) =>
    images.generate({ provider: "openai", model: "image-generation", prompt, signal });
  const turns = () => fake.requests().filter(({ method }) => method === "turn/start");
  return { root, fake, images, make, turns };
}
const reasonOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "made an image",
    (error: Error) => error.message,
  );

it("gives Codex one prompt and nothing to work with, and keeps no thread", async () => {
  const { root, fake, make, turns } = await setup({ mcpServers: ["github", "files"] });
  expect(await make("A boat")).toEqual({
    mimeType: "image/png",
    data: "iVBORw0KGgo=",
    revisedPrompt: "Red boat",
  });
  const { params } = fake.requests().find(({ method }) => method === "thread/start")!;
  expect(params).toMatchObject({
    cwd: root,
    ephemeral: true,
    environments: [],
    sandbox: "read-only",
    approvalPolicy: "never",
    config: {
      web_search: "disabled",
      project_doc_max_bytes: 0,
      notify: [],
      agents: { enabled: false },
      mcp_servers: { github: { enabled: false }, files: { enabled: false } },
      features: {
        image_generation: true,
        shell_tool: false,
        unified_exec: false,
        apps: false,
        plugins: false,
        hooks: false,
      },
    },
  });
  // Cake's own tools would be here.
  expect(params).not.toHaveProperty("dynamicTools");
  expect(turns().map(({ params }) => params.input)).toEqual([[{ type: "text", text: "A boat" }]]);
  expect(fake.left()).toEqual([]);
});

it.each([
  ["LIMIT", /plan has reached its limit for now. It resets at 2027-01-15T08:00:00.000Z/],
  ["REFUSE_IMAGE", /OpenAI refused this request/],
  ["FAIL_IMAGE", /could not make the image/],
  ["SILENT", /ended without making an image/],
  ["CRASH", /Codex/],
  ["RUN_COMMAND", /tried to do more than make an image, so Cake stopped it/],
])("%s: says why there is no image, asks once and names no account", async (prompt, reason) => {
  const { fake, make, turns } = await setup();
  const said = await reasonOf(make(prompt));
  expect(said).toMatch(reason);
  expect(said).not.toContain("ada@example.com");
  expect(turns()).toHaveLength(1);
  expect(fake.left()).toEqual([]);
});

it.each([
  ["not installed", {}, "nowhere", /Codex/],
  ["too old", { version: "0.179.0" }, "codex", /Cake needs Codex 0\.180\.0/],
  ["signed out", { account: { account: null, requiresOpenaiAuth: true } }, "codex", /signed out/],
  [
    "signed in with an API key",
    { account: { account: { type: "apiKey" }, requiresOpenaiAuth: true } },
    "codex",
    /an API key is billed for each image/,
  ],
] as const)(
  "%s: lists the model with the reason and starts no turn",
  async (_, state, at, reason) => {
    const { images, make, turns } = await setup(state, at);
    const [model, ...more] = await images.list();
    expect(more).toEqual([]);
    expect(model).toMatchObject({ provider: "openai", id: "image-generation" });
    expect(model?.unavailable).toMatch(reason);
    expect(await reasonOf(make("A boat"))).toMatch(reason);
    expect(turns()).toEqual([]);
  },
);

it("stops Codex when the user cancels", async () => {
  const { root, fake, make, turns } = await setup();
  const controller = new AbortController();
  const made = reasonOf(make("WAIT", controller.signal));
  await expect.poll(() => turns().length).toBe(1);
  controller.abort();
  expect(await made).not.toBe("made an image");
  expect(fake.left()).toEqual([]);
  expect((await readdir(root)).some((name) => name.endsWith(".png"))).toBe(false);
});
