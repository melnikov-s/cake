import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { screen } from "@testing-library/react";
import { afterAll, expect, it, onTestFinished, vi } from "vitest";
import { newSession } from "./harness/navigation";
import { startCake } from "./harness/start-cake";

const environment = { ...process.env };
const open = () =>
  process
    .getActiveResourcesInfo()
    .filter((kind) => /^(Timeout|ProcessWrap|TCP|FSEvent|MessagePort|Worker)/.test(kind))
    .sort();
const openBefore = open();
let home: string | undefined;

// Cleanup runs when a test finishes, so only what follows the tests can see it.
afterAll(async () => {
  expect(existsSync(home!), "the temporary folder").toBe(false);
  expect(process.env).toEqual(environment);
  expect(document.body.childElementCount).toBe(0);
  // vi.waitFor's interval and timeout are themselves active resources on every retry.
  const deadline = Date.now() + 5_000;
  // test-time: process — Check Node handle disposal; interval-based assertions themselves keep handles alive.
  while (Date.now() < deadline && !isDeepStrictEqual(open(), openBefore)) await delay(50);
  expect(open()).toEqual(openBefore);
});

it("runs apart from the user's Cake, keys and network, and keeps saved data over a restart", async () => {
  vi.stubEnv("OPENAI_API_KEY", "a key of the developer");
  onTestFinished(() => void vi.unstubAllEnvs());
  const cake = await startCake({ projects: ["alpha", "beta"] });
  home = cake.folders.home;
  expect(process.env.CAKE_HOME).toBe(home);
  expect(process.env.HOME).not.toBe(environment.HOME);
  expect(process.env.OPENAI_API_KEY).toBeUndefined();
  await expect(fetch("https://example.com/")).rejects.toThrow();
  expect(cake.blockedHosts).toContain("example.com");
  await expect(startCake()).rejects.toThrow("already running");

  const composer = await newSession(cake, "beta");
  await cake.user.type(composer, "Hello");
  await cake.user.click(screen.getByRole("button", { name: "Send" }));
  (await cake.model.nextTurn()).say("Hello from the model.").end();
  await screen.findByText("Hello from the model.");
  await cake.restart();
  await screen.findByText("Hello from the model.");
  expect((await cake.savedState()).projects.map(({ name }) => name)).toEqual(["alpha", "beta"]);
});

it("closes Cake after a test that leaves a reply unfinished", async () => {
  const cake = await startCake();
  home = cake.folders.home;
  await cake.user.type(await newSession(cake), "Hello");
  await cake.user.click(screen.getByRole("button", { name: "Send" }));
  (await cake.model.nextTurn()).say("Still writing");
  await screen.findByText("Still writing");
});
