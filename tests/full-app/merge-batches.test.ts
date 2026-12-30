import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, cp, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { screen, waitFor, within } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { system } from "./harness/electron";
import { openProjectChat, showSessions } from "./harness/navigation";
import { startCake } from "./harness/start-cake";

/**
 * Checked merge batches, on the whole app with real Git. Only the model is scripted, and the
 * clock can jump. The names a test needs from the feature are the three settings in `batching`
 * and the visible text of the queue: its row in Sessions and its view.
 */

type Call = readonly [tool: string, input: object];
const cakeCall = (command: string, input: object = {}): Call => ["cake", { command, input }];
const bash = (command: string): Call => ["bash", { command }];
const plan = (...calls: Call[]) => `PLAN ${JSON.stringify(calls)}`;
const commit = (file: string, text: string, subject = `Add ${file}`) =>
  bash(`echo '${text}' > ${file}.txt && git add -A && git commit -qm '${subject}'`);
/** The claim that the final checks passed is missing on purpose. */
const finished = { readyToMerge: true, taskCompleted: true };
const ready = (claims: object = finished) => cakeCall("worktrees.reportReadiness", claims);
/** Looks twice a second. `waitFor` looks at every change of the screen, also those it causes. */
const eventually = <T>(look: () => T | Promise<T>) =>
  vi.waitFor(look, { timeout: 45_000, interval: 500 });
/**
 * For hangs only, and each wait ends sooner by itself. The longest test is steady work
 * for one minute, and for more than three on a busy computer.
 */
const limit = 600_000;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const lines = (text: string) => text.split("\n").filter(Boolean);
const alive = (pid: number) => {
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

async function startProject(settings: object = {}, baseText = "base") {
  startClock();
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
    files: async ({ project }) => {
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
    results: string[];
  } = { plan: () => [], asked: [], results: [] };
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

it(
  "merges each session on its own claim until the project has a check command",
  async () => {
    const project = await startProject({ mergeBatchMinutes: 5 });
    const defaults = await project.settings();
    expect(defaults).toMatchObject({
      mergeCheckCommand: "",
      mergeBatchMinutes: 15,
      mergeBatchTriggerSessions: 5,
    });
    expect(defaults.mergeCheckTimeoutSeconds).toBeGreaterThan(0);

    await project.delegate({ Alpha: [commit("alpha", "alpha"), ready()] });
    await project.delegate({
      Beta: [commit("beta", "beta"), ready({ ...finished, validationPassed: true })],
    });
    await project.resolved("Beta");
    expect(project.subjects()).toEqual(["Add beta", "Base"]);
    expect(project.checks()).toEqual([]);

    await project.configure();
    const [refused] = await project.ask(
      cakeCall("projects.settings.update", {
        projectPath: project.main,
        changes: { mergeCheckTimeoutSeconds: 0 },
      }),
    );
    expect(refused).toContain("mergeCheckTimeoutSeconds");
    expect(await project.settings()).toMatchObject(project.batching);

    await project.enqueue({ Gamma: [commit("gamma", "gamma")] });
    expect(project.subjects()).toEqual(["Add beta", "Base"]);
    expect(await project.queue()).toContain("Waiting for 1 working session");
    await project.finishWorker();
    await project.resolved("Gamma");
    expect(project.subjects()).toEqual(["Add gamma", "Add beta", "Base"]);
    expect(project.checks()).toHaveLength(1);
  },
  limit,
);

it(
  "checks what joins within 30 minutes once, together, and moves main to that commit",
  async () => {
    const project = await startProject({ mergeBatchMinutes: 30 });
    await project.configure();
    await project.enqueue({
      Alpha: [commit("alpha", "one"), commit("alpha", "two", "Extend alpha")],
    });
    project.advance(20);
    await project.enqueue({ Beta: [commit("beta", "beta")] });
    project.advance(8);
    await project.settle();
    expect(project.checks()).toEqual([]);

    project.advance(2);
    await project.resolved("Alpha", "Beta");
    expect(project.checks()).toHaveLength(1);
    const [{ commit: checked, folder }] = project.checks() as [{ commit: string; folder: string }];
    expect(project.moves()).toEqual([checked]);
    expect(git(project.main, "rev-list", "--merges", "main")).toBe("");
    expect(project.subjects().sort()).toEqual(["Add alpha", "Add beta", "Base", "Extend alpha"]);
    expect(folder).not.toBe(project.main);
    expect(folder).not.toMatch(/\/(?:alpha|beta)-[^/]*$/);
    expect(git(project.main, "status", "--porcelain")).toBe("");
  },
  limit,
);

it(
  "runs one batch at a time and starts the next when its own timer is up",
  async () => {
    const project = await startProject();
    await project.configure();
    project.hold();
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    project.advance(10);
    await project.checkStarted(1);
    await project.enqueue({ Beta: [commit("beta", "beta")] });
    await project.release();
    await project.resolved("Alpha");
    expect(project.subjects()).toEqual(["Add alpha", "Base"]);
    await project.settle();
    expect(project.checks(), "the timer of the second batch still runs").toHaveLength(1);

    project.hold();
    project.advance(10);
    await project.checkStarted(2);
    await project.enqueue({ Gamma: [commit("gamma", "gamma")] });
    project.advance(10);
    await project.settle();
    expect(project.checks(), "the second batch still runs").toHaveLength(2);
    await project.release();
    await project.resolved("Beta", "Gamma");
    expect(project.subjects()).toEqual(["Add gamma", "Add beta", "Add alpha", "Base"]);
    expect(project.moves()).toEqual(project.checks().map((check) => check.commit));
  },
  limit,
);

it(
  "combines and checks again when main moved during the check",
  async () => {
    const project = await startProject();
    await project.configure();
    project.hold();
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    project.advance(10);
    await project.checkStarted(1);
    const direct = await project.commitToMain("notes.txt", "changed meanwhile");
    await project.release();
    await project.resolved("Alpha");
    expect(project.checks()).toHaveLength(2);
    expect(project.moves()).toEqual([direct, project.checks()[1]!.commit]);
    expect(project.subjects()).toEqual(["Add alpha", "Change notes.txt", "Base"]);
  },
  limit,
);

it(
  "returns a conflicting branch, and its agent prunes and returns a failing one and merges the others",
  async () => {
    const project = await startProject();
    await project.configure();
    await project.enqueue({
      Alpha: [commit("alpha", "alpha")],
      Beta: [commit("beta", "BROKEN")],
      Gamma: [commit("shared", "from gamma", "Change shared")],
      Delta: [commit("delta", "delta")],
    });
    await project.delegate({ Outside: [] });
    project.agent.plan = (text) => {
      const combined = /without any repair: (\w+)/.exec(text)?.[1];
      return [
        cakeCall("sessions.tool-prune", { sessionId: project.id("Beta") }),
        cakeCall("sessions.tool-prune", { sessionId: project.id("Outside") }),
        cakeCall("worktrees.requestCorrection", {
          ...project.reviewed("Beta", text),
          instructions: "The check finds a word that it forbids.",
        }),
        cakeCall("worktrees.startMergeBatch", {
          sessions: [project.reviewed("Alpha", text), project.reviewed("Delta", text)],
          recheck: {
            commit: combined,
            steps: [{ step: project.batching.mergeCheckCommand, run: "all" }],
          },
        }),
      ];
    };
    const before = await project.commitToMain("shared.txt", "from main");
    project.advance(10);
    await project.resolved("Alpha", "Delta");
    await eventually(() => expect(project.received).toHaveLength(3));
    const evidence = (session: string) =>
      project.received.find((message) => message.session === session)!.text;
    expect(evidence("Gamma")).toContain("shared.txt");
    // The pruned session does not show its first message in the form that names its task.
    const corrections = project.received.filter(({ text }) =>
      text.includes("The check finds a word that it forbids."),
    );
    expect(corrections).toHaveLength(1);
    expect(corrections[0]?.text).toContain("Rebase onto the current main");
    const [pruned, refused] = project.agent.results.map((result) => JSON.parse(result));
    expect(pruned).toMatchObject({ ok: true, results: [{ status: "compacted" }] });
    expect(refused).toMatchObject({ ok: false, results: [{ status: "unauthorized" }] });
    expect(project.agent.asked).toHaveLength(1);
    const [handover = ""] = project.agent.asked;
    expect(handover).toContain("Last line: this is BROKEN");
    expect(handover).not.toContain("First line of the check");
    expect(handover).toContain("can be tool-pruned");
    const output = handover
      .match(/\/[^\s`'")]+/g)!
      .map((path) => path.replace(/[.,:;]$/, ""))
      .find((path) => existsSync(path) && path.startsWith(project.cake.folders.home));
    expect(readFileSync(output!, "utf8")).toContain("First line of the check");

    const [direct, ...merged] = project.moves();
    expect(direct).toBe(before);
    expect(project.passed()).toEqual(expect.arrayContaining(merged));
    expect(project.subjects().sort()).toEqual([
      "Add alpha",
      "Add delta",
      "Base",
      "Change shared.txt",
    ]);
  },
  limit,
);

it(
  "wakes Project Chat when the agent of a batch gives up, and goes on when it says so",
  async () => {
    const project = await startProject({}, "BROKEN");
    await project.configure();
    await project.enqueue({
      Alpha: [commit("alpha", "alpha")],
      Beta: [commit("beta", "beta")],
    });
    project.agent.plan = () => [
      cakeCall("worktrees.stopMergeBatch", { reason: "Main itself is BROKEN." }),
    ];
    project.advance(10);
    await eventually(async () =>
      expect(await project.queue()).toContain("The agent stopped the batch"),
    );
    expect(project.checks()).toHaveLength(1);
    expect(project.tip()).toBe(project.base);
    expect(project.received).toEqual([]);

    // Nobody writes to Project Chat, because a message would take the notice along.
    await eventually(() => {
      project.advance(1);
      expect(project.received).toHaveLength(1);
    });
    const [{ session, text } = { session: "", text: "" }] = project.received;
    expect(session).toBe("Project Chat");
    expect(text).toContain("The merge queue stopped: The agent stopped the batch");
    expect(text).toContain("Main itself is BROKEN.");
    for (const name of ["Alpha", "Beta"]) expect(text).toContain(`${name} work`);
    expect(text).toContain("Cake gave this batch to session");
    await project.resolvedAs("Repair the merge batch of 2 sessions");

    await project.commitToMain("shared.txt", "repaired");
    const [restarted, again] = await project.ask(
      cakeCall("worktrees.restartMergeQueue"),
      cakeCall("worktrees.restartMergeQueue"),
    );
    expect(JSON.parse(restarted!)).toEqual({
      sessionIds: [expect.any(String), expect.any(String)],
    });
    expect(again).toContain("Nothing started");
    await project.resolved("Alpha", "Beta");
    expect(project.passed()).toContain(project.tip());
  },
  limit,
);

it(
  "leaves out a session that gets a message while it waits or is checked, until it finishes",
  async () => {
    const project = await startProject();
    await project.configure();
    await project.enqueue({
      Alpha: [commit("alpha", "alpha")],
      Beta: [commit("beta", "beta")],
      Gamma: [commit("gamma", "gamma")],
    });
    const left = (name: string) =>
      eventually(async () => expect(await project.queue()).not.toContain(`${name} work`));
    const work = (name: string) => [
      bash(`while [ ! -e '${project.at("continue")}' ]; do sleep 0.05; done`),
      commit(name, `more ${name}`, `Extend ${name}`),
      ready(),
    ];
    await project.send("Alpha", ...work("alpha"));
    await left("Alpha");
    project.hold();
    project.advance(10);
    await project.checkStarted(1);
    await project.send("Beta", ...work("beta"));
    await left("Beta");
    await project.release();
    await project.resolved("Gamma");
    expect(project.subjects()).toEqual(["Add gamma", "Base"]);
    expect(project.passed()).toContain(project.tip());

    writeFileSync(project.at("continue"), "");
    await project.queued("Alpha", "Beta");
    project.advance(10);
    await project.resolved("Alpha", "Beta");
    expect(project.subjects().slice(0, 4).sort()).toEqual([
      "Add alpha",
      "Add beta",
      "Extend alpha",
      "Extend beta",
    ]);
    expect(project.moves()).toHaveLength(2);
  },
  limit,
);

it(
  "keeps uncommitted files in the main checkout and waits only for files that the batch changes",
  async () => {
    const project = await startProject();
    await project.configure();
    const inMain = (file: string) => join(project.main, file);
    const status = () => git(project.main, "status", "--porcelain");
    writeFileSync(inMain("notes.txt"), "unfinished notes\n");
    writeFileSync(inMain("staged.txt"), "staged\n");
    git(project.main, "add", "staged.txt");
    writeFileSync(inMain("untracked.txt"), "untracked\n");
    const before = status();
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    project.advance(10);
    await project.resolved("Alpha");
    expect(status()).toBe(before);
    expect(readFileSync(inMain("notes.txt"), "utf8")).toBe("unfinished notes\n");

    writeFileSync(inMain("shared.txt"), "unfinished\n");
    await project.enqueue({ Beta: [commit("shared", "from beta", "Change shared")] });
    project.advance(10);
    await eventually(async () => expect(await project.queue()).toContain("shared.txt"));
    await project.settle();
    expect(project.subjects()).toEqual(["Add alpha", "Base"]);
    expect(readFileSync(inMain("shared.txt"), "utf8")).toBe("unfinished\n");
    expect(project.received).toEqual([]);

    git(project.main, "checkout", "--", "shared.txt");
    project.advance(1);
    await project.resolved("Beta");
    expect(project.subjects()).toEqual(["Change shared", "Add alpha", "Base"]);
    expect(status()).toBe(before);
  },
  limit,
);

it(
  "ends every process of a check that runs out of time, and merges nothing",
  async () => {
    // The check itself measures this, in real time.
    const project = await startProject({ mergeCheckTimeoutSeconds: 5 });
    await project.configure();
    project.hold();
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    project.advance(10);
    await eventually(() => expect(project.processes()).toHaveLength(2));
    const processes = project.processes();
    await eventually(async () => expect(await project.queue()).toContain("ran out of time"));
    expect(processes.filter(alive)).toEqual([]);
    await project.settle();
    expect(project.tip()).toBe(project.base);
  },
  limit,
);

it(
  "keeps a check running while Cake is closed, and merges what it passed",
  async () => {
    const project = await startProject();
    await project.configure();
    project.hold();
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    project.advance(10);
    await eventually(() => expect(project.processes()).toHaveLength(2));
    const processes = project.processes();
    await project.cake.restart(async () => {
      expect(processes.filter(alive)).toEqual(processes);
      expect(project.tip()).toBe(project.base);
    });
    await project.open();
    await eventually(async () => expect(await project.queue()).toMatch(/checking/i));
    expect(processes.filter(alive)).toEqual(processes);
    await project.release();
    await project.resolved("Alpha");
    expect(project.checks()).toHaveLength(1);
    expect(project.passed()).toEqual([project.tip()]);
  },
  limit,
);

it.each(["while the batch waits", "during the check", "before main moves", "after main moved"])(
  "loses no session and merges nothing twice after a crash %s",
  async (moment) => {
    const project = await startProject();
    await project.configure();
    await project.enqueue({ Alpha: [commit("alpha", "alpha")] });
    if (moment === "while the batch waits") project.snapshot();
    else if (moment === "during the check") {
      project.hold();
      project.advance(10);
      await project.checkStarted(1);
      project.snapshot();
      await project.release();
      // Restore the mid-check snapshot only once the original check is done reading its checkout.
      // Otherwise crash() can delete it under the final git rev-parse and record an empty pass.
      await eventually(() => expect(project.passed()).toEqual([project.checks()[0]!.commit]));
    } else {
      const copied = await project.snapshotWhenMainIs(
        moment === "before main moves" ? "prepared" : "committed",
      );
      project.advance(10);
      await copied();
    }
    const moved = moment === "after main moved";
    let checksBefore = 0;
    await project.crash(() => {
      checksBefore = project.checks().length;
      expect(project.subjects()).toEqual(moved ? ["Add alpha", "Base"] : ["Base"]);
    });

    project.advance(10);
    await project.resolved("Alpha");
    await project.settle();
    expect(project.subjects()).toEqual(["Add alpha", "Base"]);
    expect(project.moves()).toHaveLength(1);
    expect(project.passed()).toContain(project.tip());
    expect(git(project.main, "status", "--porcelain")).toBe("");
    // Only the session still working at the crash needs recovery, never the queued one.
    expect(project.received).toEqual([
      { session: "Worker", text: expect.stringContaining("Cake interrupted this task") },
    ]);
    if (moved) expect(project.checks()).toHaveLength(checksBefore);
  },
  limit,
);

it(
  "shows the queue in place of Project Chat and starts the batch from there",
  async () => {
    const project = await startProject({ mergeBatchMinutes: 30 });
    await project.configure();
    await project.enqueue({
      Alpha: [commit("alpha", "alpha")],
      Beta: [commit("beta", "beta")],
    });
    expect(await project.queue()).toContain("Waiting for 1 working session");
    expect(await project.queue()).toMatch(/Starts in (?:2[89]|30) minutes at the latest/);
    const [facts] = await project.ask(cakeCall("worktrees.mergeQueue"));
    expect(JSON.parse(facts!), "Project Chat sees what the user sees").toMatchObject({
      batchStart: "automatic",
      decides: true,
      sessions: [{ title: "Alpha work" }, { title: "Beta work" }],
    });
    const view = await project.openQueue();
    view.getByRole("button", { name: "Alpha work" });
    view.getByRole("button", { name: "Beta work" });
    expect(project.checks()).toEqual([]);
    project.hold();
    await project.cake.user.click(view.getByRole("button", { name: "Check and merge all" }));
    await project.checkStarted(1);
    await eventually(async () => expect(await project.queue()).toMatch(/^Merge queue.*checking/i));
    await project.release();
    await project.resolved("Alpha", "Beta");
    // The other worker is not ready, so there is nothing left in the queue.
    await screen.findByRole("button", { name: "Merge queue: Nothing is waiting" });
  },
  limit,
);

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
    expect(after, "the manager keeps its role and the work its readiness").toBe(before);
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
