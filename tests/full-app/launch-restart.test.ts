import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  defaultProjectSettings,
  type ApplicationState,
} from "../../src/contracts/application/application-data";
import type * as DiskWriteLedger from "../../src/services/diagnostics/disk-write-ledger";
import { composer } from "./harness/memory";
import { openProjectChat } from "./harness/navigation";
import { type RunningCake, startCake } from "./harness/start-cake";

/** Sees each file just before Cake replaces it, so a copy of the disk is one a crash can leave. */
const disk = vi.hoisted(() => ({ write: (_file: string, _content: string) => {} }));
vi.mock("../../src/services/diagnostics/disk-write-ledger", async (original) => {
  const ledger = await original<typeof DiskWriteLedger>();
  return {
    ...ledger,
    countDiskWrite: (file: string, content: string | Uint8Array) => {
      disk.write(file, String(content));
      ledger.countDiskWrite(file, content);
    },
  };
});

const task = "Remove the unused packages.";
const title = "Remove packages";
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const textOf = (content: unknown) =>
  Array.isArray(content)
    ? content.map((part: { text?: string }) => part.text ?? "").join("\n")
    : String(content ?? "");
const eventually = <T>(look: () => T | Promise<T>) =>
  vi.waitFor(look, { timeout: 30_000, interval: 100 });

const scriptedPreset: ApplicationState["modelPresets"][number] = {
  id: "10000000-0000-4000-8000-0000000000c1",
  name: "Scripted",
  integration: "scripted",
  provider: "fixture",
  modelId: "fixture-model",
  thinkingLevel: "off",
  fastMode: false,
};

/** An approved integration that can't recover its input after a restart. */
async function installScripted(state: string, directory: string) {
  const path = join(process.cwd(), "tests/fixtures/scripted-integration.ts");
  const source = await readFile(path, "utf8");
  const fingerprint = createHash("sha256").update(source).digest("hex");
  await mkdir(join(state, "integrations"), { recursive: true });
  await mkdir(join(state, "integration-approvals"), { recursive: true });
  await writeFile(join(state, "integrations/scripted.ts"), source);
  await writeFile(
    join(state, "integration-approvals/scripted.json"),
    JSON.stringify({ version: 1, path, fingerprint }),
  );
  vi.stubEnv("CAKE_SCRIPTED_DIRECTORY", directory);
  onTestFinished(() => void vi.unstubAllEnvs());
}

/** Project Chat has started a session in a worktree of its own, whose setup waits for `setUp`. */
async function launching({ repeats = false, scripted = false } = {}) {
  const outside = await realpath(await mkdtemp(join(tmpdir(), "cake-launch-")));
  onTestFinished(() => rm(outside, { recursive: true, force: true }));
  const ready = join(outside, "ready");
  const cake = await startCake({
    state: ({ projects, modelPresets }) => ({
      projects: projects.map((project) => ({
        ...project,
        settings: {
          ...defaultProjectSettings(),
          worktreeSetupCommands: `while [ ! -e '${ready}' ]; do sleep 0.05; done; . '${ready}'`,
        },
      })),
      ...(scripted ? { modelPresets: [...modelPresets, scriptedPreset] } : null),
    }),
    files: async ({ project, state }) => {
      if (scripted) await installScripted(state, outside);
      git(project(), "init", "-q", "-b", "main");
      git(project(), "config", "user.name", "Fixture");
      git(project(), "config", "user.email", "fixture@example.com");
      await writeFile(join(project(), ".gitignore"), "set-up\n");
      git(project(), "add", "-A");
      git(project(), "commit", "-qm", "Base");
    },
  });
  const project = cake.folders.project();
  const root = dirname(project);
  const heard: string[] = [];
  const worked: { prompts: number }[] = [];
  let launched = false;
  void (async () => {
    for (;;) {
      const turn = await cake.model.nextTurn(2 ** 31 - 1);
      const said = turn.messages.map(({ role, content }) => ({ role, text: textOf(content) }));
      const prompts = said.filter(({ role, text }) => role === "user" && text.includes(task));
      if (said.some(({ text }) => text.includes("Start that work"))) {
        heard.push(said.at(-1)!.text);
        const refused = heard.at(-1)!.includes("Nothing was started");
        if (launched && (!repeats || refused || heard.length > 1)) turn.say("Noted.").end();
        else {
          launched = true;
          turn
            .call("cake", {
              command: "sessions.create",
              input: {
                workspacePath: project,
                name: title,
                worktreeName: "packages",
                newTodo: true,
                initialPrompt: task,
                ...(scripted ? { model: scriptedPreset.name } : null),
              },
            })
            .end();
        }
      } else {
        worked.push({ prompts: prompts.length });
        turn.say("Removed them.").end();
      }
    }
  })();
  await openProjectChat(cake);
  await cake.user.type(await composer("Message Project Chat"), "Start that work{Enter}");
  const copy = join(outside, "disk");
  return {
    cake,
    project,
    outside,
    heard,
    worked,
    setUp: (commands = "echo done > set-up") => writeFile(ready, commands),
    copied: () => existsSync(copy),
    copyDisk: () => execFileSync("cp", ["-Rp", root, copy]),
    restoreDisk: async () => {
      for (const name of await readdir(root))
        await rm(join(root, name), { recursive: true, force: true, maxRetries: 10 });
      await cp(copy, root, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    },
  };
}

const savedLaunches = ({ folders }: RunningCake) =>
  readdirSync(join(folders.state, "session-launches")).filter((name) => name.endsWith(".json"));
type Launch = Awaited<ReturnType<typeof launching>>;

/** One session works on the task, it was asked once, and Project Chat knows. */
async function expectFinished({ cake, project, heard, worked }: Launch) {
  await eventually(() => expect(heard.join("\n")).toContain("Cake finished it after the restart"));
  const told = heard.filter((text) => text.includes("Cake restarted during your call"));
  expect(told).toHaveLength(1);
  const { projects } = await cake.savedState();
  const todos = projects[0]?.todos?.items ?? [];
  expect(todos).toMatchObject([
    { title, state: "open", associations: [{ kind: "session", sessionId: expect.any(String) }] },
  ]);
  const [link] = todos[0]!.associations;
  const sessionId = link?.kind === "session" ? link.sessionId : "";
  expect(told[0]).toContain(`Session: ${sessionId}. To-do: ${todos[0]!.id}.`);
  await eventually(() => expect(worked.length).toBeGreaterThan(0));
  // An answer that the restart cut off is asked for again, with the prompt in it once.
  for (const { prompts } of worked) expect(prompts).toBe(1);
  // One worktree beside the project, and it is set up.
  const checkouts = git(project, "worktree", "list", "--porcelain")
    .split("\n")
    .flatMap((line) => (line.startsWith("worktree ") ? [line.slice("worktree ".length)] : []));
  expect(checkouts).toHaveLength(2);
  expect(existsSync(join(checkouts[1]!, "set-up"))).toBe(true);
  expect(git(project, "branch", "--format=%(refname:short)").split("\n")).toHaveLength(2);
  // Cake removes the saved launch only after it told Project Chat.
  await eventually(() => expect(savedLaunches(cake)).toEqual([]));
}

const nth = (count: number, matches: (file: string, content: string) => boolean) => {
  let seen = 0;
  return (file: string, content: string) => matches(file, content) && ++seen === count;
};
const launchFile = (file: string) => dirname(file).endsWith("session-launches");
const inFamilies = (part: string) => (file: string, content: string) =>
  basename(file) === "session-families.json" && content.includes(part);

/** The write that the crash prevents. Everything before it is on the disk. */
const crashes: Record<string, () => (file: string, content: string) => boolean> = {
  "saving the launch, before its worktree": () => nth(2, launchFile),
  "making the checkout, before its record": () =>
    nth(1, (file, content) => basename(file) === "worktrees.json" && content.includes("packages")),
  "recording the worktree": () => nth(3, launchFile),
  "its setup, before its parent is saved": () => nth(1, inFamilies("sessionParents")),
  "saving its parent, before its owner": () => nth(1, inFamilies('"requester"')),
  "saving its owner, before its purpose": () => nth(1, inFamilies("sessionPurposes")),
  "saving its purpose, before what it owes": () => nth(1, inFamilies('"requestMessageId"')),
  "saving what it owes, before its prompt": () =>
    nth(
      1,
      (file, content) =>
        dirname(file).endsWith("recovery-intents") &&
        content.includes(task) &&
        content.includes('"ProjectSession"'),
    ),
  "saving its prompt, before its to-do": () =>
    nth(1, (file, content) => basename(file) === "application.json" && content.includes(title)),
};

/** Crashes Cake during a launch and starts it again, after `change` if there is one. */
async function crashDuring(
  step: string,
  change?: (launch: Launch) => unknown,
  options?: Parameters<typeof launching>[0],
) {
  const prevents = crashes[step]!();
  const launch = await launching(options);
  let answered = 0;
  disk.write = (file, content) => {
    if (launch.copied() || !prevents(file, content)) return;
    launch.copyDisk();
    answered = launch.worked.length;
  };
  await launch.setUp();
  await eventually(() => expect(launch.copied()).toBe(true));
  disk.write = () => {};
  await launch.cake.restart(async () => {
    await launch.restoreDisk();
    launch.heard.length = 0;
    launch.worked.length = answered;
    await change?.(launch);
  });
  return launch;
}

it.each(Object.keys(crashes))(
  "finishes a session launch once after a crash that follows %s",
  async (step) => expectFinished(await crashDuring(step)),
  60_000,
);

/** As if the user removed the model while Cake was closed. */
const removeModel = (launch: Launch) => {
  const [name] = savedLaunches(launch.cake);
  const file = join(launch.cake.folders.state, "session-launches", name!);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  saved.data.model.modelId = "removed-model";
  writeFileSync(file, JSON.stringify(saved));
};

it.each<[string, string, (launch: Launch) => unknown]>([
  [
    "its setup fails",
    "making the checkout, before its record",
    (launch) => launch.setUp("echo 'No registry' >&2; exit 3"),
  ],
  ["its model is gone", "saving its owner, before its purpose", removeModel],
])(
  "undoes an interrupted session launch if %s after the restart",
  async (_reason, step, change) => {
    const launch = await crashDuring(step, change);
    const { cake, project, heard, worked } = launch;
    await eventually(() => expect(heard.join("\n")).toContain("could not finish it and undid it"));
    await eventually(() => expect(savedLaunches(cake)).toEqual([]));
    expect(heard.filter((text) => text.includes("Cake restarted during your call"))).toHaveLength(
      1,
    );
    expect(heard.join("\n")).not.toContain("could not be removed");
    expect(worked).toEqual([]);
    expect((await cake.savedState()).projects[0]?.todos?.items ?? []).toEqual([]);
    expect(git(project, "worktree", "list").split("\n")).toHaveLength(1);
    expect(git(project, "branch", "--format=%(refname:short)")).toBe("main");
  },
  60_000,
);

it("does not send the prompt again if Cake can't tell whether the session has it", async () => {
  const { cake, project, heard, outside } = await crashDuring(
    "saving its purpose, before what it owes",
    ({ outside }) => rm(join(outside, "calls.jsonl")),
    { scripted: true },
  );
  await eventually(() => expect(heard.join("\n")).toContain("can't tell whether that session has"));
  await eventually(() => expect(savedLaunches(cake)).toEqual([]));
  expect(readFileSync(join(outside, "calls.jsonl"), "utf8")).not.toContain('"submit"');
  expect(git(project, "worktree", "list").split("\n")).toHaveLength(2);
}, 60_000);

it("starts one session if the agent repeats its call after the restart", async () => {
  const launch = await launching({ repeats: true });
  await eventually(() =>
    expect(git(launch.project, "worktree", "list")).toContain("agent/packages-"),
  );
  await launch.cake.restart(async () => {
    launch.heard.length = 0;
  });
  await eventually(() => expect(launch.heard.join("\n")).toContain("Nothing was started"));
  await launch.setUp();
  await expectFinished(launch);
}, 60_000);

it("finishes a session launch once after the user quits during its setup", async () => {
  const launch = await launching();
  await eventually(() =>
    expect(git(launch.project, "worktree", "list")).toContain("agent/packages-"),
  );
  await launch.cake.restart(() => launch.setUp());
  await expectFinished(launch);
}, 60_000);
