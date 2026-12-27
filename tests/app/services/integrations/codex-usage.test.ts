import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readCodexUsage } from "../../../../src/services/integrations/codex-usage";
import type { FakeCodexState } from "../../../fixtures/fake-codex";
import { codexAccount, codexUsage, installFakeCodex } from "../../../helpers/fakeCodex";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cake-codex-usage-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Names the exact program, so that no test can reach the real one and its sign-in. */
const read = (
  state: FakeCodexState,
  { signal = new AbortController().signal, timeout = 20_000 } = {},
) => {
  const executable = join(root, "codex");
  const fake = installFakeCodex(executable, state);
  const env = {
    HOME: root,
    PATH: process.env.PATH,
    OPENAI_API_KEY: "key",
    CAKE_CODEX_EXECUTABLE: executable,
  };
  return { fake, usage: readCodexUsage(signal, env, timeout) };
};
const normal = { account: codexAccount, usage: codexUsage };
const note = "Codex’s own sign-in. GPT models in Cake may use another account.";

it("reads every limit and whose they are, asks for nothing else, and ends the program", async () => {
  const { fake, usage } = read(normal);
  expect(await usage).toEqual({
    limits: [
      { name: "5 hours", usedPercent: 37, resetsAt: "2026-12-27T03:00:00.000Z" },
      { name: "Week", usedPercent: 64, resetsAt: "2026-12-31T07:00:00.000Z" },
      { name: "30 days", scope: "GPT-Test-Spark", usedPercent: 0 },
      {
        name: "Spending limit",
        scope: "GPT-Test-Spark",
        usedPercent: 20,
        resetsAt: "2026-12-31T07:00:00.000Z",
      },
    ],
    account: { name: "ada@example.com · Plus", note },
  });
  expect(fake.left()).toEqual([]);
  expect(fake.log()[0]).toMatchObject({ args: ["app-server"], openaiApiKey: null });
  expect(fake.requests().map(({ method }) => method)).toEqual([
    "initialize",
    "initialized",
    "account/read",
    "account/rateLimits/read",
  ]);
  expect(fake.requests()[2]).toMatchObject({ params: { refreshToken: false } });
});

it("reads the single limit of an older version, and names another account and workspace", async () => {
  const { rateLimits } = codexUsage;
  const { usage } = read({
    account: {
      account: {
        type: "chatgpt",
        email: "grace@example.com",
        planType: "team",
        workspaceName: "Navy",
      },
    },
    usage: { rateLimits: { primary: rateLimits.primary, secondary: null } },
  });
  expect(await usage).toEqual({
    limits: [{ name: "5 hours", usedPercent: 37, resetsAt: "2026-12-27T03:00:00.000Z" }],
    account: { name: "grace@example.com · Navy · Team", note },
  });
});

it.each<[string, FakeCodexState, string]>([
  ["signed out", { account: { account: null, requiresOpenaiAuth: true } }, "Codex is signed out."],
  [
    "used with an API key",
    { account: { account: { type: "apiKey" } } },
    "Codex uses an API key, which has no plan limits.",
  ],
  ["refused by OpenAI", { account: codexAccount }, "Codex couldn’t get plan usage from OpenAI."],
  [
    "crashing",
    { ...normal, crashesOn: "account/rateLimits/read" },
    "Codex stopped before it reported plan usage.",
  ],
  [
    "answering with another account format",
    { ...normal, account: { user: "ada@example.com" } },
    "Codex’s answer has an unknown format.",
  ],
  [
    "answering with another usage format",
    { ...normal, usage: { rateLimits: { primary: { used: "37%" } } } },
    "Codex’s answer has an unknown format.",
  ],
  [
    "answering with an impossible date",
    { ...normal, usage: { rateLimits: { primary: { usedPercent: 1, resetsAt: 1e300 } } } },
    "Codex’s answer has an unknown format.",
  ],
  [
    "without limits",
    { ...normal, usage: { rateLimits: { primary: null, secondary: null } } },
    "OpenAI reported no limits for this plan.",
  ],
])(
  "says why when Codex is %s, in Cake's own words, and ends the program",
  async (_, state, reason) => {
    const { fake, usage } = read(state);
    await expect(usage).rejects.toThrow(new Error(reason));
    expect(fake.left()).toEqual([]);
  },
);

it("asks for no usage without a ChatGPT sign-in", async () => {
  const { fake, usage } = read({ ...normal, account: { account: null } });
  await expect(usage).rejects.toThrow("Codex is signed out.");
  expect(fake.requests().some(({ method }) => method === "account/rateLimits/read")).toBe(false);
});

it("gives up on a slow Codex, and leaves neither it nor its helper behind", async () => {
  const { fake, usage } = read(
    { ...normal, silentOn: "account/rateLimits/read", stubborn: true },
    { timeout: 5_000 },
  );
  await expect(usage).rejects.toThrow("Codex took too long to answer.");
  expect(fake.log().filter(({ event }) => event === "start")).toHaveLength(2);
  expect(fake.log().some(({ event }) => event === "asked to stop")).toBe(true);
  await expect.poll(fake.left).toEqual([]);
}, 20_000);

it("ends Codex when nobody waits for the answer any more", async () => {
  const abort = new AbortController();
  const { fake, usage } = read({ ...normal, silentOn: "account/read" }, { signal: abort.signal });
  const ended = expect(usage).rejects.toThrow();
  await expect.poll(() => fake.requests().length, { timeout: 10_000 }).toBe(3);
  abort.abort();
  await ended;
  expect(fake.left()).toEqual([]);
});

it("prefers a Codex the user installed, then takes the one in the ChatGPT app", async () => {
  const inApp = join(root, "Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex");
  const env = { HOME: root, PATH: join(root, "bin") };
  const own = installFakeCodex(join(root, "bin/codex"), normal);
  const bundled = installFakeCodex(inApp, normal);
  await readCodexUsage(new AbortController().signal, env);
  expect(own.log()).not.toEqual([]);
  expect(bundled.log()).toEqual([]);
  rmSync(join(root, "bin"), { recursive: true });
  await readCodexUsage(new AbortController().signal, env);
  expect(bundled.log()).not.toEqual([]);
});

it("says that Codex is missing", async () => {
  const env = { HOME: root, CAKE_CODEX_EXECUTABLE: join(root, "none") };
  await expect(readCodexUsage(new AbortController().signal, env)).rejects.toThrow(
    "Codex isn’t installed.",
  );
});
