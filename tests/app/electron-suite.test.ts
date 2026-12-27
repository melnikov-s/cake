import { globSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { electronSuite, serialSpecs, suiteWorkers } from "../../scripts/electron-suite";

const files = ["browser", "composer", "keep-awake", "resource-use", "tooltip"].map(
  (name) => `/repo/tests/electron/${name}.smoke.spec.ts`,
);
const run = (...args: string[]) => {
  const suite = electronSuite(args, files);
  return {
    ...suite,
    projects: suite.projects.map(({ testMatch, ...project }) => ({
      ...project,
      specs: testMatch.map((file) => basename(file, ".smoke.spec.ts")),
    })),
  };
};

it("runs the serial specs alone after the parallel ones, also when those fail", () => {
  expect(run()).toEqual({
    args: [],
    workers: 3,
    projects: [
      { name: "parallel", specs: ["browser", "composer", "tooltip"], teardown: "serial" },
      { name: "serial", specs: ["keep-awake", "resource-use"], workers: 1 },
    ],
  });
});

it("asks for no more workers than it has parallel files", () => {
  expect(run("tests/electron/browser.smoke.spec.ts:12")).toMatchObject({
    args: ["tests/electron/browser.smoke.spec.ts:12"],
    workers: 1,
    projects: [{ name: "parallel", specs: ["browser"] }],
  });
  expect(run("browser", "tooltip").workers).toBe(2);
  expect(run("keep-awake", "resource-use")).toMatchObject({
    workers: 1,
    projects: [{ name: "serial", workers: 1 }],
  });
  const many = Array.from({ length: 20 }, (_, index) => `/repo/${index}.smoke.spec.ts`);
  expect(electronSuite([], many).workers).toBe(suiteWorkers);
});

it.each([
  ["--workers=2", 2],
  ["-j", 1],
])(
  "takes the worker count from %s and leaves it out of Playwright's arguments",
  (option, count) => {
    const suite = option.includes("=")
      ? run(option, "--reporter", "list")
      : run(option, String(count), "--reporter", "list");
    expect(suite).toMatchObject({ args: ["--reporter", "list"], workers: count });
  },
);

it("keeps serial specs alone when Playwright picks single tests", () => {
  expect(run("-g", "opens a file")).toMatchObject({
    workers: 1,
    projects: [{ name: "all", specs: files.map((file) => basename(file, ".smoke.spec.ts")) }],
  });
  // Without a serial spec there is nothing to keep alone.
  expect(run("browser", "composer", "-g", "opens a file")).toMatchObject({
    workers: 2,
    projects: [{ name: "parallel", specs: ["browser", "composer"] }],
  });
});

it("runs another config with one worker", () => {
  expect(run("--config=playwright.foreground.config.ts").workers).toBe(1);
});

it("names only specs that exist as serial", () => {
  const directory = join(import.meta.dirname, "../electron");
  const existing = globSync("**/*.spec.ts", { cwd: directory });
  const serial = electronSuite([], existing).projects.find(({ name }) => name === "serial");
  expect(serial?.testMatch).toHaveLength(serialSpecs.size);
});
