# Electron renderer testing

Electron specs are for what a simulated browser cannot prove. App behavior is tested by default with jsdom integration tests that use the real stores and components; see the [test policy](agent-verification.md#test-policy).

## Compiled-output boundary

The Electron Playwright fixtures launch Cake from `out/`. Source edits are not present there until the application is rebuilt. Run `pnpm build:slim` after the final source change and before diagnosing an ordinary Electron smoke-test result. Slim builds omit local Swift speech/dictation helpers and never invoke Swift or download native speech assets, even when a full build previously populated `out/`. The app reports those local engines as unavailable; it does not compile them at runtime. Use `pnpm build` only when the test genuinely verifies bundled native engines or native packaging. A passing or failing smoke test against stale output is not evidence about the current source tree.

Remote-backend smoke tests also spawn `out/server/main.mjs`; build it with `pnpm build:server` before running them directly. `pnpm test:electron` builds slim output and the server before running Playwright; `pnpm test:electron:full` is the explicit full-build alternative. A task branch runs Electron specs only [when its assignment calls for them](agent-verification.md#checks-on-a-task-branch): build slim once and run only the affected cases with `pnpm test:electron:run ...`. Launch a slim snapshot with `pnpm build:start:slim`. If unsure whether native compilation is needed, use slim.

## Loading specs

Playwright loads specs, and the backend source they import, without Vite. A static `?raw` or
`?inline` import anywhere in that source stops them from loading. Import such a file with
`await import()` where it is used, as `src/services/storage/chatMemorySql.ts` does. `pnpm lint`
fails when a spec cannot be loaded; `pnpm lint:electron-specs` runs only that check. It lists the
suite without starting Electron or waiting in the Electron run queue.

## Interaction coverage

Use an isolated `_electron` Playwright fixture for:

- real layout and scrolling;
- real text selection, including across highlighted code;
- frames and web views;
- native windows and their focus;
- starting, quitting and restarting the built app.

Focus moves, controlled inputs, keyboard shortcuts, slash commands, popovers and dialogs belong in a jsdom integration test. A new spec states why jsdom cannot prove its behavior. Extend an existing spec before adding one.

When a spec does cover a chat composer, assert that the input is focused, accepts real typing, retains the typed value, and enables or performs submission. For assistant-message selection, cover both prose and fenced code and capture the selection at the assistant-message boundary using native DOM events.

Streamdown first renders a fallback code tree and then replaces it with highlighted tokens. Wait for the highlighted code DOM to settle before measuring character rectangles or dragging the mouse; otherwise a test can select stale or partial nodes.

## Tests that also pass on a busy Mac

The whole suite runs with four applications beside other sessions' work, so every step can take
several times as long as alone. These patterns failed only under that load:

- **Hover near an edge.** When `hover` or `click` has to retry, Playwright scrolls the target to the
  edge of its scroll area: under the composer, or in a way that closes a tooltip. Use `pointAt` from
  `tests/electron/fixtures/pointer.ts`, which never scrolls.
- **A state that lasts a moment.** An assertion can pass because it ran before an update arrived.
  Assert what stays, such as the delivered message and not the queue just before delivery.
- **Waiting for all animations.** `animation.finished` never settles for a spinner. Leave out those
  with infinite `iterations`.
- **A file that a fake process reads.** `writeFile` empties the file first, so the process can read
  half of it and crash. Write a second file and `rename` it over the first.
- **The first answer of VS Code, a new shell or a capture command, and a prepared review.** The
  default five seconds are too short.
- **A window that closes on a click.** It can close before the click has returned. Ignore that error
  only if `page.isClosed()`.

A longer wait is the last thing to try. Two failures that looked like slow steps were input that
Cake lost: text typed into a terminal that was still opening, and a selection made during a send.

To reproduce such a failure, copy the spec to four temporary files and run them together with
`--repeat-each=5`.

The specs of the resource monitors set `checkSeconds` in `CAKE_SMOKE_RESOURCE_LIMITS`, so Cake checks
every 10 seconds and not every minute.

## Sharing one running Cake

Launching Electron takes about two seconds; starting Cake again in a process that already runs takes
about 0.7. A spec with several cases imports `test` from `tests/electron/fixtures/shared-cake.ts`
instead of launching for each one:

```ts
test("rows keep their height", async ({ openCake }) => {
  const { application, page, paths } = await openCake({
    seed: (paths) => scenario.seed(paths, "dark"),
  });
});
```

`openCake` makes a temporary profile, runs `seed`, and starts Cake on it in the worker's shared
process. After the test it closes Cake, runs the cleanup that `seed` returned, and removes the
profile. `captureVisual` takes `{ launch: (options) => sharedCake.launch(options ?? {}) }` to do the
same for a capture scenario; `layout-captures.smoke.spec.ts` shows it.

Closing means a complete shutdown: backend, database, windows, the single-instance lock and the
default session's storage are gone, and the next test gets a new Cake on its own `CAKE_HOME`, Pi
directory and Electron profile. What stays is the process itself:

- anything a test changed through `application.evaluate`, such as a replaced `Menu.popup` or `fetch`;
- listeners and routes added to `application` or its context;
- Chromium partitions other than the default one, such as the one of Browser Mode.

Launch a separate application for a test that does this and can't undo it, or that checks starting,
quitting or restarting. Do not mix the two in one file: a worker holds one application at a time, and
the separate launch would wait for the shared one to quit. A changed `args` or 30 opened profiles
restart the shared process.

Such a file sets `test.describe.configure({ mode: "parallel" })`, because its tests need no order.

## Background execution and native focus

Every automated launch stays off the user's screen: tests, visual captures, performance runs and
`pnpm electron:run`. The launch code enforces this, so a test needs no setup for it.

- `_electron.launch` from `scripts/queued-electron.mjs` always sets `CAKE_ELECTRON_SMOKE=1` and
  loads `src/main/background-electron.ts` before the launched entry, even one that isn't Cake.
  Cake's own entry installs the same guard whenever `CAKE_ELECTRON_SMOKE=1`, which covers packaged
  apps and `pnpm electron:run`.
- New windows are created with `show: false`. Calls that would show a window, open DevTools in a
  window of their own, or activate the app throw an error that names the call.
- Native menus, dialogs, notifications and external links answer as if the user dismissed them, and
  log `[cake:background] suppressed`. A native menu would otherwise bring its hidden window on
  screen. Replace the native call to choose an item, as `tests/electron/fixtures/native-menu.ts` does.
- On macOS the process gives up its Dock icon before Electron is ready. The system still lists it as
  a regular app for the first few hundredths of a second.

DOM input focus and real fake-device microphone capture work in hidden windows.
For real clicks inside sandboxed widgets, launch with `framePointer: true`. This keeps the native
hidden window even in the [Linux trial](agent-verification.md#trying-electron-shards-without-gating-merges).
Use `clickInFrame` from `tests/electron/fixtures/widget-pointer.ts` when a frame first appears or
moves. It waits for pointer delivery before clicking once. Use `captureWidgetWindow` for full-window
screenshots in these tests.
`tests/electron/background-windows.smoke.spec.ts` covers the guard.

`pnpm dev`, `dev:manual`, `start` and `start:direct` are for a person who wants to see the app, and
open a normal window. An agent that needs a running app uses `pnpm dev:agent`, which sets
`CAKE_ELECTRON_SMOKE=1` and serves the renderer's DevTools Protocol on `http://127.0.0.1:9222`.
If that port is taken, choose another: `pnpm dev:agent --remoteDebuggingPort 9333`, or
`REMOTE_DEBUGGING_PORT=9333`.

`pnpm dev:agent` and every `pnpm electron:run` command start with an empty temporary profile and
state, so they run beside the user's Cake without sharing its data or its single-instance lock. The
run prints the paths in a `[cake:electron] temporary state` line and deletes them once all its
processes have exited. To choose a path, or to keep the state for the next run, set it yourself; Cake
uses it as it is and never deletes it:

| Variable                  | What it holds                                           |
| ------------------------- | ------------------------------------------------------- |
| `CAKE_ELECTRON_USER_DATA` | Electron profile and window state, single-instance lock |
| `CAKE_HOME`               | Cake's own state, logs and caches                       |
| `PI_CODING_AGENT_DIR`     | Pi sessions, settings and sign-ins                      |

Each one is separate: naming one leaves the others temporary. The build is slim unless
`CAKE_BUILD_MODE=full` is set, because the native build cache is in `CAKE_HOME` and a new one would
compile Swift first.

A test specifically verifying **native OS window focus/blur** is different from focusing a DOM
input. Keep it separate, tagged `@foreground`, and skipped unless
`CAKE_ELECTRON_FOREGROUND_TESTS=1` is explicitly supplied. The default `playwright.config.ts`
excludes this tag even when the environment flag is inherited. Foreground tests require
the separate `playwright.foreground.config.ts`, the environment flag, and `foreground: true` in the
test's `electron.launch` call, which fails without the flag. Agents must not set the flag without the
user's permission, unless they run on a dedicated CI/test desktop:

```sh
CAKE_ELECTRON_FOREGROUND_TESTS=1 pnpm test:electron:run --config playwright.foreground.config.ts
```

This opt-in preserves native window-blur coverage without opening/focusing a window for every
microphone, playback, typing, or speech-settings test. Hidden-window results are not proof of
native OS focus behavior.

## Shared automated-run queue

Supported project workflows share a **host-wide limit across processes, Cake sessions, and
worktrees on the same desktop user account**: six **applications open at once** by default. A run holds one
slot for each of its Playwright workers, and other commands hold one. A run starts as soon as one slot
is free, with as many workers as are free up to the number it wants, and keeps that number to its end.
The rest wait FIFO. This is resource control in the launch tooling, not an instruction for agents to
coordinate themselves. The installed Cake application is neither queued nor stopped. This Electron
guard is separate from the repository's
[shared validation lane](agent-verification.md#shared-local-validation-lane), which also covers
builds, tests, lint and typecheck. Use canonical pnpm validation scripts to acquire validation before
Electron admission.

- `playwright.config.ts` runs spec files in four workers, or fewer for fewer files.
  `[cake:electron] #12 uses 2 of 4 workers` says how many a run got. `--workers=N` lowers the number.
  Each worker has its own applications and profiles.
- Specs that need the machine to themselves are listed as `serialSpecs` in
  `scripts/electron-suite.ts`. They run one at a time after all others, also when those failed. Add a
  spec there if it measures time or resources, or tests the power state or process identity. A run
  that picks tests with `-g` or `--project` and includes one of them uses one worker.
- The foreground and performance configs use one worker.
- All configs acquire admission before tests and their time budgets start, including direct
  `pnpm exec playwright test ...` commands. More workers than admitted fail before tests start.
- macOS has one clipboard for all applications. A test that really copies, cuts or pastes does so
  inside `withSystemClipboard` from `tests/electron/clipboard-harness.ts`, which takes turns across
  workers and runs and restores what the user had there.
- `pnpm visual:capture` is supervised the same way but
  [doesn't wait or take a slot](agent-verification.md#screenshots-and-the-queue). `status`
  counts running captures as `captures`.
- Snapshot `pnpm start`, `start:direct`, `dev`, `dev:agent`, and
  `dev:manual` use the same gate. Performance/session-switching tools inherit it through
  their Playwright invocation.
- Playwright launches import `_electron` from `scripts/queued-electron.mjs`. Its executable
  shim registers detached process groups before starting the real executable. Even
  concurrent launch calls inside one worker are serialized; close the current application
  before awaiting another launch. A test of several desktop clients sharing one backend
  passes `alongsideCurrentApplication: true` to start its second client while the first stays
  open; later ordinary launches still wait for both. The single-instance smoke test's bare second-instance
  probe intentionally runs within the admitted test against the **same locked profile**;
  it must exit without starting another application backend.
- For an additional validation script use `pnpm electron:run node path/to/script.mjs` (and
  the queued Electron import if using Playwright), or
  `pnpm electron:run electron-vite dev --inspect 9230`. Do not wrap a command that itself
  unconditionally invokes `electron:run`;
  nested independent admissions wait for their outer run.

Read or change the shared developer-workflow limit with the same queue authority:

```sh
pnpm electron:queue status       # JSON capacity, running, queued
pnpm electron:queue capacity 3   # allow three applications at once
pnpm electron:queue capacity 6   # restore the default limit
```

Capacity must be a positive integer. It is stored once in the host queue database, not
chosen per session or environment. Increases admit waiting runs immediately; decreases
let existing runs finish and admit no more until fewer applications than the new limit are open.
These commands are standalone launch-tool controls, also available to agents through Bash,
not Cake Settings UI values. The selected limit survives process/session exits; removing
the temporary queue database (including OS temp cleanup) resets it to the default.

FIFO tickets and the shared limit live in `/tmp/cake-electron-runs-<uid>.sqlite`, independent of working directory,
`CAKE_HOME`, `HOME`, and `TMPDIR`. Terminal feedback shows queued ticket/position, active/limit counts,
internal launch waiting, timeout, and release. Ctrl-C/SIGTERM withdraws a queued request or
aborts its running job. The programmatic `runElectronCommand` also accepts an AbortSignal
and positive `timeoutMs`; the default running deadline is 30 minutes, excluding queue wait.
The whole-suite `pnpm test:electron` and `test:electron:full` scripts raise it to 180 minutes
through `CAKE_ELECTRON_RUN_TIMEOUT_MINUTES`, because the suite outlasts 30 minutes when it gets one worker;
targeted `pnpm test:electron:run` reruns keep the default.
Long-running apps opt out: `pnpm dev`, `dev:agent`, `dev:manual`, `start` and `start:direct`
pass `--interactive` (CLI) or `timeoutMs: Infinity`, so they are never killed with exit 124.
Each holds one of the shared slots until it exits. `dev:agent` has no window to remind anyone of
it, so stop it when you finish.

A detached supervisor outlives the invoking shell/agent process, terminates only its owned
job/process groups on cancellation, and releases admission after cleanup. Bootstrap and
executable-shim IPC watchdogs also clean their groups if the supervisor crashes. A subsequent
request reclaims a dead supervisor's ticket only after all recorded groups are gone; it never
kills an existing application based on its name, age, debug port, or stale metadata. The
SQLite file and capacity remain, but successful cleanup leaves no request/group/admission
rows and no held lock.

### Coverage limits

This is not an OS-wide Electron sandbox. Raw Electron binaries, direct unwrapped
`electron-vite` commands, custom Playwright configs/imports, and arbitrary agent shell scripts
can bypass it. Use the supported entrypoints above; new maintained launch paths must join
them. Already-running processes and worktrees on revisions without this implementation are
not retroactively controlled. Different OS user accounts have separate queues. macOS/Linux
are supported; Windows admissions fail explicitly rather than silently running unqueued.

The normal app's smoke-mode parent watchdog (`src/main/parent-watchdog.ts`) remains useful
outside these project runners. Fatal smoke errors log to stderr instead of opening a modal
startup dialog. A Playwright test or launch script still names its own `CAKE_ELECTRON_USER_DATA`,
`CAKE_HOME` and `PI_CODING_AGENT_DIR` for each launch: the temporary state above comes from
`pnpm electron:run` and `dev:agent`, not from the Playwright configs, and a shared profile collides
with the user's single-instance lock.

## Regression scope

Changes to shared `Chat`, `ChatStore`, composer or Markdown behavior need integration tests for every materially affected consumer, including normal project chat input and slash commands. Changes to their layout, scrolling or text selection also need a fresh build and the existing Electron specs for those consumers.

When two implementation hypotheses fail, pause broad edits. Record what the real Electron fixture proved, remove temporary instrumentation, and run one narrow experiment against the unresolved boundary.
