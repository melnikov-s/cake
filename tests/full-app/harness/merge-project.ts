import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, cp, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { screen, waitFor, within } from "@testing-library/react";
import { expect, onTestFinished, vi } from "vitest";
import { openProjectChat, showSessions } from "./navigation";
import { type CakeData, startCake } from "./start-cake";

/**
 * A project with checked merge batches, on the whole app with real Git. Only the model is
 * scripted, and the clock can jump. The names a test needs from the feature are the three
 * settings in `batching` and the visible text of the queue: its row in Sessions and its view.
 */

type Call = readonly [tool: string, input: object];
export const cakeCall = (command: string, input: object = {}): Call => ["cake", { command, input }];
export const bash = (command: string): Call => ["bash", { command }];
const plan = (...calls: Call[]) => `PLAN ${JSON.stringify(calls)}`;
export const commit = (file: string, text: string, subject = `Add ${file}`) =>
  bash(`echo '${text}' > ${file}.txt && git add -A && git commit -qm '${subject}'`);
/** The claim that the final checks passed is missing on purpose. */
export const finished = { readyToMerge: true, taskCompleted: true };
export const ready = (claims: object = finished) => cakeCall("worktrees.reportReadiness", claims);
/** Looks twice a second. `waitFor` looks at every change of the screen, also those it causes. */
export const eventually = <T>(look: () => T | Promise<T>) =>
  vi.waitFor(look, { timeout: 45_000, interval: 500 });
/**
 * For hangs only, and each wait ends sooner by itself. The longest test is steady work
 * for one minute, and for more than three on a busy computer.
 */
export const limit = 600_000;

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const lines = (text: string) => text.split("\n").filter(Boolean);
export const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** Time passes as usual, and a test can jump ahead with `vi.advanceTimersByTime`. */
function startClock() {
  let last = performance.now();
  // Vitest's own `shouldAdvanceTime` falls behind on a busy computer, and then every wait grows.
  // test-time: process — Pace virtual timers alongside real Git subprocesses during a simulated restart.
  const pace = setInterval(() => {
    const now = performance.now();
    vi.advanceTimersByTime(now - last);
    last = now;
  }, 10);
  const { clearInterval: stop } = globalThis;
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  onTestFinished(() => {
    stop(pace);
    vi.useRealTimers();
  });
}

/**
 * The HTTP client ends a request after five minutes without data, by the clock that a test lets
 * jump. Pi then sends the request again, so the model would get one message twice.
 */
function keepSilentRequests() {
  const client: { dispatch: (options: object, handler: unknown) => boolean } = Reflect.get(
    globalThis,
    Symbol.for("undici.globalDispatcher.2"),
  );
  const { dispatch } = client;
  client.dispatch = (options, handler) =>
    dispatch.call(client, { ...options, headersTimeout: 0, bodyTimeout: 0 }, handler);
  onTestFinished(() => void (client.dispatch = dispatch));
}

export async function startProject(
  settings: object = {},
  baseText = "base",
  prepare?: CakeData["files"],
) {
  startClock();
  keepSilentRequests();
  // Outside Cake's folders, so that a crash does not undo it.
  const outside = await realpath(await mkdtemp(join(tmpdir(), "cake-merge-batches-")));
  onTestFinished(() => rm(outside, { recursive: true, force: true }));
  const at = (name: string) => join(outside, name);
  const check = at("check.sh");
  await writeFile(
    check,
    `echo "start $(git rev-parse HEAD) $PWD" >> '${at("checks")}'
echo "First line of the check"
if [ -e '${at("hold")}' ]; then
  (trap '' TERM; while [ -e '${at("hold")}' ]; do sleep 0.05; done) &
  echo "$$ $!" >> '${at("processes")}'
  wait $!
fi
seq 1 5000
if git grep -l BROKEN; then echo "Last line: this is BROKEN"; exit 1; fi
echo "pass $(git rev-parse HEAD) $PWD" >> '${at("checks")}'
`,
  );
  const batching = {
    mergeCheckCommand: `sh '${check}'`,
    mergeBatchMinutes: 10,
    mergeCheckTimeoutSeconds: 7_200,
    ...settings,
  };

  const cake = await startCake({
    state: ({ projects }) => ({
      projects: projects.map((project) => ({ ...project, autoMergeEnabled: true })),
    }),
    files: async (folders) => {
      const { project, piAgent } = folders;
      await prepare?.(folders);
      // The other models of the provider, for tests that choose one.
      const models = join(piAgent, "models.json");
      const { providers } = JSON.parse(readFileSync(models, "utf8"));
      const [standard] = providers.fixture.models;
      for (const name of ["Strong", "Other"])
        providers.fixture.models.push({ ...standard, id: name.toLowerCase(), name });
      await writeFile(models, JSON.stringify({ providers }));
      // The same limit until an answer starts, which is Pi's own.
      await writeFile(join(piAgent, "settings.json"), JSON.stringify({ httpIdleTimeoutMs: 0 }));
      git(project(), "init", "-q", "-b", "main");
      git(project(), "config", "user.name", "Fixture");
      git(project(), "config", "user.email", "fixture@example.com");
      await writeFile(join(project(), "shared.txt"), `${baseText}\n`);
      await writeFile(join(project(), "notes.txt"), "notes\n");
      git(project(), "add", "-A");
      git(project(), "commit", "-qm", "Base");
    },
  });
  onTestFinished(() => rm(at("hold"), { force: true }));
  const { user } = cake;
  const main = cake.folders.project();
  const root = dirname(main);
  const base = git(main, "rev-parse", "main");

  // The agent of every chat: it makes the calls of the plan in its last message, then ends.
  const received: { session: string; text: string }[] = [];
  /** What the session does that Cake gives a batch whose check failed. By default it only ends. */
  const agent: {
    plan: (text: string) => Call[];
    asked: string[];
    /** The model of each of its responses. */
    models: string[];
    results: string[];
  } = { plan: () => [], asked: [], models: [], results: [] };
  // Keep one real, eligible turn open when exercising the trigger, deadline or manual controls.
  const worker = Promise.withResolvers<() => void>();
  const answers = new Map<string, (results: string[]) => void>();
  const textOf = (content: unknown) =>
    Array.isArray(content)
      ? content.map((part: { text?: string }) => part.text ?? "").join("\n")
      : String(content ?? "");
  void (async () => {
    for (;;) {
      const turn = await cake.model.nextTurn(2 ** 31 - 1);
      const last = turn.messages.findLastIndex(({ role }) => role === "user");
      const text = textOf(turn.messages[last]?.content);
      if (/^Task Worker$/m.test(text)) {
        worker.resolve(() => turn.say("Finished without changes.").end());
        continue;
      }
      const results = turn.messages.slice(last + 1).filter(({ role }) => role === "tool");
      const forAgent = text.includes("Cake gave you a merge batch whose check failed");
      if (forAgent && !results.length) agent.asked.push(text);
      if (forAgent) agent.models.push(turn.model);
      const calls = forAgent
        ? agent.plan(text)
        : (JSON.parse(/^PLAN (.*)$/m.exec(text)?.[1] ?? "[]") as Call[]);
      const next = calls[results.length];
      if (next) turn.call(...next).end();
      else turn.say("I finished what this message asked for.").end();
      const task = turn.messages.map(({ content }) => textOf(content)).join("\n");
      if (forAgent) agent.results = results.map(({ content }) => textOf(content));
      else if (!calls.length)
        received.push({ session: /^Task (\w+)$/m.exec(task)?.[1] ?? "Project Chat", text });
      if (!next)
        answers.get(/^Request \d+$/m.exec(text)?.[0] ?? "")?.(
          results.map(({ content }) => textOf(content)),
        );
    }
  })();

  let requests = 0;
  /** Has Project Chat make these calls and returns their results. */
  const ask = async (...calls: Call[]) => {
    const request = `Request ${++requests}`;
    const answered = new Promise<string[]>((resolve) => answers.set(request, resolve));
    if (!screen.queryByRole("combobox", { name: "Message Project Chat" }))
      await openProjectChat(cake);
    await eventually(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
    await user.click(await screen.findByRole("combobox", { name: "Message Project Chat" }));
    await user.paste(`${request}\n${plan(...calls)}`);
    await user.keyboard("{Enter}");
    return answered;
  };
  const open = async () => {
    await openProjectChat(cake);
    await showSessions(cake);
  };
  await open();

  const ids = new Map<string, string>();
  /** Delegates one task per entry, each in its own worktree. */
  const delegate = async (tasks: Record<string, Call[]>, resultDelivery = "ignore") => {
    const results = await ask(
      ...Object.entries(tasks).map(([name, calls]) =>
        cakeCall("sessions.create", {
          workspacePath: main,
          name: `${name} work`,
          worktreeName: name.toLowerCase(),
          newTodo: true,
          initialPrompt: `Task ${name}\n${plan(...calls)}`,
          resultDelivery,
        }),
      ),
    );
    Object.keys(tasks).forEach((name, index) =>
      ids.set(name, (JSON.parse(results[index]!) as { sessionId: string }).sessionId),
    );
  };
  const send = (name: string, ...calls: Call[]) =>
    ask(
      cakeCall("sessions.send", {
        sessionId: ids.get(name),
        text: `More for ${name}\n${plan(...calls)}`,
        delivery: "prompt",
        resultDelivery: "ignore",
      }),
    );

  /** Has a session make these calls and returns their results. */
  const askSession = async (name: string, ...calls: Call[]) => {
    const request = `Request ${++requests}`;
    const answered = new Promise<string[]>((resolve) => answers.set(request, resolve));
    await ask(
      cakeCall("sessions.send", {
        sessionId: ids.get(name),
        text: `${request}\n${plan(...calls)}`,
        delivery: "prompt",
        resultDelivery: "ignore",
      }),
    );
    return answered;
  };

  const queueRow = () => screen.getByRole("button", { name: /^Merge queue: / });
  /** Opens the queue in place of Project Chat, where it stays until something else opens. */
  const openQueue = async () => {
    const shown = () => screen.queryByRole("heading", { level: 1 })?.closest("section");
    if (shown()?.getAttribute("aria-label") !== "Merge queue") {
      // A new to-do or session can bring another list to the front.
      await showSessions(cake);
      await user.click(queueRow());
    }
    return within(
      await waitFor(() => {
        const view = shown();
        expect(view?.getAttribute("aria-label")).toBe("Merge queue");
        return view!;
      }),
    );
  };
  /** Everything the queue says about work that is in it. */
  const queue = async () => {
    const view = await openQueue();
    const parts = ["Current batch", "Queue status", "Next batch"].flatMap((name) =>
      view.queryAllByRole("region", { name }).map(({ textContent }) => textContent),
    );
    return [`Merge queue: ${view.getByRole("heading", { level: 1 }).textContent}`, ...parts].join(
      "\n",
    );
  };
  /** Delegates finished work and waits until all of it is in the queue. */
  const enqueue = async (tasks: Record<string, Call[]>) => {
    await delegate(
      Object.fromEntries(Object.entries(tasks).map(([name, calls]) => [name, [...calls, ready()]])),
    );
    await queued(...Object.keys(tasks));
  };
  const queued = (...names: string[]) =>
    eventually(async () => {
      const text = await queue();
      for (const name of names) expect(text).toContain(`${name} work`);
    });

  const resolved = (...names: string[]) => resolvedAs(...names.map((name) => `${name} work`));
  const resolvedAs = (...titles: string[]) =>
    eventually(async () => {
      await showSessions(cake);
      const header = screen.getByRole("button", { name: /^Resolved sessions/ });
      if (header.getAttribute("aria-expanded") !== "true") await user.click(header);
      const list = within(screen.getByRole("region", { name: "Resolved sessions" }));
      for (const title of titles) list.getByRole("button", { name: new RegExp(`^${title}`) });
    });

  const checkLog = (kind: "start" | "pass") =>
    existsSync(at("checks"))
      ? lines(readFileSync(at("checks"), "utf8"))
          .map((line) => line.split(" "))
          .filter(([state]) => state === kind)
          .map(([, checked, folder]) => ({ commit: checked!, folder: folder! }))
      : [];
  const advance = (minutes: number) => void vi.advanceTimersByTime(minutes * 60_000);

  return {
    cake,
    main,
    base,
    batching,
    received,
    agent,
    /** A session of a batch as its agent names it, with the commit that Cake told it. */
    reviewed: (name: string, text: string) => {
      // Cake names full IDs in messages, and short ones in results.
      const [, sessionId, commit] =
        new RegExp(`session (\\S*${ids.get(name)}\\S*), commit (\\w+)`).exec(text) ?? [];
      return { sessionId, commit };
    },
    advance,
    ask,
    askSession,
    id: (name: string) => ids.get(name),
    open,
    delegate,
    enqueue,
    send,
    queue,
    queued,
    openQueue,
    resolved,
    resolvedAs,
    at,
    finishWorker: async () => (await worker.promise)(),
    configure: async () => {
      const [saved] = await ask(
        cakeCall("projects.settings.update", { projectPath: main, changes: batching }),
      );
      expect(JSON.parse(saved!)).toMatchObject({ ok: true });
      expect(JSON.parse(saved!)).toMatchObject({ settings: batching });
      await delegate({ Worker: [] });
      await worker.promise;
    },
    settings: async () =>
      (
        JSON.parse((await ask(cakeCall("projects.settings.get", { projectPath: main })))[0]!) as {
          settings: Record<string, unknown>;
        }
      ).settings,
    /** Gives Cake time to do something that it must not do. */
    settle: async () => {
      for (let round = 0; round < 2; round++) {
        advance(0.1);
        await ask(cakeCall("sessions.list"));
      }
    },
    /** Checks wait until `release`, in a process that ignores the polite request to stop. */
    hold: () => writeFileSync(at("hold"), ""),
    release: () => rm(at("hold")),
    processes: () =>
      existsSync(at("processes"))
        ? readFileSync(at("processes"), "utf8").trim().split(/\s+/).map(Number)
        : [],
    checks: () => checkLog("start"),
    passed: () => checkLog("pass").map((entry) => entry.commit),
    checkStarted: (count: number) =>
      eventually(() => expect(checkLog("start")).toHaveLength(count)),
    tip: () => git(main, "rev-parse", "main"),
    subjects: () => lines(git(main, "log", "--format=%s", "main")),
    /** Every commit that main has pointed to since the test began, oldest first. */
    moves: () =>
      lines(git(main, "reflog", "show", "--format=%H", "main"))
        .reverse()
        .slice(1),
    commitToMain: async (file: string, text: string) => {
      await writeFile(join(main, file), `${text}\n`);
      git(main, "commit", "-qm", `Change ${file}`, "--", file);
      return git(main, "rev-parse", "main");
    },
    /** Copies the disk as it is now, for `crash`. */
    snapshot: () => execFileSync("cp", ["-Rp", root, at("disk")]),
    /** Copies the disk while Git moves main: before it does (`prepared`) or after (`committed`). */
    snapshotWhenMainIs: async (state: "prepared" | "committed") => {
      const hook = join(main, ".git", "hooks", "reference-transaction");
      await writeFile(
        hook,
        `#!/bin/sh
[ "$1" = ${state} ] && [ ! -e '${at("disk")}' ] && grep -q ' refs/heads/main$' || exit 0
cp -Rp '${root}' '${at("copying")}'
rm '${at("copying")}/project/.git/hooks/reference-transaction'
mv '${at("copying")}' '${at("disk")}'
`,
      );
      await chmod(hook, 0o755);
      return () => eventually(() => expect(existsSync(at("disk"))).toBe(true));
    },
    /** Starts Cake on the copied disk, as after a crash at that moment. */
    crash: async (whileClosed: () => void) => {
      await cake.restart(async () => {
        for (const name of await readdir(root))
          // A check outlives Cake, so it can still write here for a moment.
          await rm(join(root, name), { recursive: true, force: true, maxRetries: 10 });
        await cp(at("disk"), root, {
          recursive: true,
          preserveTimestamps: true,
          verbatimSymlinks: true,
        });
        // Git removes its own locks when it ends, also after a crash of Cake.
        for (const file of await readdir(join(main, ".git"), { recursive: true }))
          if (file.endsWith(".lock")) await rm(join(main, ".git", file));
        whileClosed();
      });
      await open();
    },
  };
}
