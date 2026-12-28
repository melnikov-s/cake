# Resource use

Cake measures its own memory, CPU and disk writes. It warns when one is far above normal, records
what was going on, and has tests that fail when idle use or disk writes regress.

- **People:** Settings → **Resource use**.
- **Agents:** `settings.resources.get` returns the same numbers and the recorded problems.
  `settings.resources.incident` returns the evidence of one.
- **Logs:** `Excessive resource use` in `desktop.log` or `server.log`, once per problem.

## Memory and CPU

### What is counted

Only processes known to be Cake's own are counted. Anything else is left out by default, so a new
kind of child process can never blame Cake by accident.

| Shown as                                 | Process                                                         | Known by                                         |
| ---------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------ |
| Main process                             | Electron's main process, or the standalone server               | Its own process ID                               |
| Windows                                  | Renderers of Cake's windows                                     | `markCakeWindow` where Cake creates the window   |
| Graphics, Network, Sound, …              | Chromium's GPU process and a fixed list of its utility services | `helperNames` in `electron-processes.ts`         |
| Dictation, Speech                        | Cake's native helpers                                           | `trackNativeHelper` where Cake starts the helper |
| Widgets (outside the total and warnings) | Renderers that only show widget frames                          | The frame's `cake-widget:` address               |

Agents, their commands, terminals, MCP servers, VS Code and browser pages are not on the page.
Neither are previews of plain HTML (`srcdoc` frames) and Chromium's spare renderer.

Some hosted work cannot be told apart, because it shares a process with Cake:

- **Graphics, Network and the other Chromium services** also serve browser pages, VS Code and
  widgets. They stay in the total, but the limits ignore them while any of those is open.
- **The main process** also runs the loop of Pi agents, their code mode and widget backend code. The
  commands they start are separate processes. CPU is only judged while no agent works.

**Memory** is macOS's footprint, the Memory column of Activity Monitor. **CPU** is the percentage of
one core, so 100% is one busy core and more is possible. Linux has no footprint: there it is
resident memory, which counts shared pages once per process. On a Windows computer neither can be
read, and the page leaves both sections out. A desktop connected to a remote backend shows that
backend's numbers.

A peak is the highest one-minute value. Averages cover the time Cake ran and the computer was awake.

### Accuracy

Compared on December 26, 2026, in an isolated app with a planted loop and leak:

| Process | Page              | macOS                            |
| ------- | ----------------- | -------------------------------- |
| Main    | 226 MB, 50.8% CPU | `footprint` 226 MB, `top` 47.7%  |
| Window  | 1,098 MB, 1.3%    | `footprint` 1,098 MB, `top` 1.3% |

`top` measured 10 seconds; the page measured the time since the last periodic check.

### Cost

One `osascript` run reads all processes and the disk count together: 41 ms of CPU and 48 ms of
waiting. It runs every minute, about 60 seconds of CPU a day or 0.07% of a core, and when someone
opens the page. The history is kept in memory and saved to `state/process-use.json` once an hour, on
exit and with a warning. A full day is about 11 KB, so under 300 KB is written a day.

### Limits

- **Memory: 3 GB for 15 minutes.**
- **CPU: 25% of a core for 15 idle minutes.** A minute is idle when no agent works, no native helper
  is used and no focused Cake window gets input. The idle minutes need not be adjacent, but must be
  within 3 hours.

Every minute has to be over the limit, so a spike never counts. The limits come from a large isolated
profile (60 sessions, 9 MB of session families, 7 MB of window state):

| Situation                                 | Memory  | CPU         |
| ----------------------------------------- | ------- | ----------- |
| Idle, first minutes and later             | 0.42 GB | 1.8%, 0.28% |
| Switching sessions without pause for 80 s | 1.88 GB | 119%        |
| One minute after that                     | 0.91 GB | 1.2%        |

These are figures from a test profile. Revisit the limits when the history has recorded real days.
One JavaScript heap ends near 4 GB, so a very fast leak can crash a process before 15 minutes pass.

The user is told once per limit, and again only after a week below it. This survives restarts.

### Budget checks

`tests/electron/resource-use.smoke.spec.ts` fails when the large profile idles above 1 GB or 10% of a
core. It measured 0.5 GB and 1.2%. `tests/electron/process-use.smoke.spec.ts` (6 minutes) proves that
a busy child process, browser page and widget change neither total nor warnings, and that a planted
loop and leak each cause one alert and one record that names the function. It lowers the limits
with `CAKE_SMOKE_PROCESS_LIMITS`, which only works with `CAKE_ELECTRON_SMOKE=1`.

## Alerts and records

**Alert me when Cake uses too much** (`execution.resourceAlerts`, on by default) covers all three
resources. An alert is a notice in Cake and a system notification when Cake is not in front. Off stops
the alerts only: problems are still recorded, logged and shown on the page. With no window open, an
alert reaches only Activity history, the log and Settings.

`recordIncident` in `src/domain/application/resourceUse.ts` assembles the record of a violation before
the alert goes out. `ResourceIncidents` writes it to `state/resource-incidents.json`, which keeps the
newest 20 with at most 48,000 characters of evidence each. A record holds what is lost otherwise:

| Entry          | Holds                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------------- |
| `numbers`      | The reading that crossed the limit                                                                 |
| `history`      | Memory and CPU by part: the last hour by minute, the day by hour. Not for disk writes              |
| `activity`     | Uptime, counts of projects, sessions and subagents, IDs of working sessions                        |
| `recentEvents` | Slow operations, renderer freezes and merges of the last hour, from the end of the log             |
| `operations`   | What ran longest and most often in the last minutes, and the ID of a [saved trace](diagnostics.md) |
| `mainProcess`  | CPU: a 10-second profile. Memory: heap statistics and 60 seconds of allocations that were kept     |
| `windows`      | The same for each Cake window, with counts of mounted chats, message parts and page elements       |

Profiles hold function names, code locations and sizes, never chat text or file contents. Heap
snapshots are never taken: they freeze Cake and contain chats. Sampling is five times (CPU) and four
times (allocations) sparser than V8's default, and runs once per problem. To add evidence, add one
entry to `recordIncident`.

**Investigate**, on the alert and in Settings, opens a new session with the record in its message
field. The user picks the project and sends it.

What a profile cannot explain, and whether `operations` helps:

- **A thread that is completely blocked** cannot be profiled. The operations that were open when it
  blocked are listed, so the culprit is among them. A loop outside any named operation is not.
- **Memory outside the JavaScript heap**, such as buffers: the size is recorded. Operations that ran
  unusually often are a lead, not proof.
- **A leak that stopped growing before the limit was crossed**: only if it grew in the last five
  minutes. Older operations are gone.
- **The inside of Graphics, native helpers, widgets and worker threads**: no. Only Cake's requests
  to them are operations.

## Disk writes

### What is counted

| Count          | Source                                                                       | Covers                                                                                                      |
| -------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `countedBytes` | `atomicWriteFile`, and `countDiskWrite` at the other large writers           | JSON state, logs, attachments, task inputs, widget builds and integration notes, per file with write counts |
| `systemBytes`  | macOS's `ri_diskio_byteswritten` for Cake's main process (`proc_pid_rusage`) | Everything that process wrote, including SQLite, Pi's transcripts and downloads, but not which file         |
| `bytes`        | The larger of the two                                                        | The number shown and compared with the total limit                                                          |

Use `countDiskWrite(path, content)` after a write that does not go through
`atomicWriteFile`. A missed writer still shows in the total, as "everything else".
SQLite has no byte counter that Node exposes, so databases are only in the total.

Commands that agents run (builds, tests, Git, Claude Code) are separate processes. macOS
keeps their writes out of Cake's count, and so does this feature: they are requested work,
not Cake's storage. Chromium's helper processes are not counted either.

There is no system count on Linux: `/proc/self/io` adds finished children to their parent,
which would blame Cake for builds. There the total is `countedBytes` alone. A desktop
connected to a remote backend shows that backend's numbers, not its own.

File labels are the end of the path with IDs replaced by `*`. Contents are never recorded.

### Cost

Measured on December 26, 2026, on an Apple silicon Mac:

- Counting a write takes about 1 µs and stays in memory.
- macOS's count comes from the same `osascript` run as memory and CPU, which writes nothing.
- The history is saved to `state/disk-writes.json` once an hour, on exit and with a warning.
  With 10 busy files it stays below 400 KB a day.

`osascript` is used because Node cannot call `proc_pid_rusage` and slim builds have no
native helper. If it fails, the total falls back to `countedBytes`.

### Limits

Within the last 24 hours:

- **One file: 4 GB.** Rewriting a 9 MB file every minute (13 GB a day) passes it after 7.5
  hours. The December 20 incident (137 GB in 14 hours) passes it within the first hour if one
  file is behind it. A 7 MB file has to be rewritten about 570 times.
- **Total: 20 GB.** Catches writers without a file label. The incident passes it in 2 hours.

A large isolated profile needed about 100 KB per message sent and answered and 0.4 MB per
session switch, by macOS's count and without the two files that were rewritten in full. That
puts 1,000 of each in a day near 0.5 GB. The limits leave room for much heavier days and for
model downloads of several gigabytes. These are figures from a test profile, not from a day
of real use; revisit the limits when the feature has recorded some.

The user is told once per file. The same file is news again only after a week below the
limit. This survives restarts. With no window open the notice only reaches Activity history,
the log and Settings.

### Budget checks

| Check                                         | Runs                     | Covers                                                                                                     |
| --------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `tests/app/backend/disk-write-budget.test.ts` | CI, `pnpm test`          | The real backend, idle for 5 minutes with a 9 MB `session-families.json`; a planted noisy writer must fail |
| `tests/electron/resource-use.smoke.spec.ts`   | `pnpm test:electron:run` | The whole app with a 7 MB window state too: idle for 65 seconds, switching, typing, sending                |

Budgets are in the tests. `temporaryExceptions` in `tests/helpers/disk-write-budget.ts` lists
`window-state.json`, because a real change still rewrites the whole file. The idle checks allow no
exceptions. Remove the entry when the file is stored in parts; do not add one to make a new writer
pass.

### Session records and application state

On December 28, 2026, a day of real use wrote 24 GB: 15.8 GB to `session-families.json` in 1,987
writes and 3.9 GB to `application.json` in 1,114. Each change rewrote the whole file, and
`application.json` was rewritten even when nothing had changed. Now a change is
[appended to a journal](../architecture/cake-storage.md#large-documents), which has its own line in
the reading, such as `state/session-families.*.journal`.

`pnpm measure:state-writes [--baseline-ref REV] [--scale DAYS]` repeats the same number of updates
on generated files of the same size, through the real stores. Measured on an Apple silicon Mac, with
the one conversion of each file on the first day included:

| One day, by macOS's count                     | Before   | After | Counted by Cake after |
| --------------------------------------------- | -------- | ----- | --------------------- |
| Session records: 1,987 changes, 7.9 MB file   | 16.24 GB | 39 MB | 8.9 MB                |
| Application state: 1,114 updates, 3.6 MB file | 3.98 GB  | 20 MB | 3.1 MB                |

Nine days in a row, in which the session records outgrew one journal, came to 59 MB a day for both.
The generated application updates include 195 that change nothing; the real share is not known.

macOS counts more than Cake does, because each synced append also writes a full block and file system
metadata: about 15 KB in all. Limits and warnings are unchanged.

## Add a resource

1. **Sampling:** a Service in `src/services/diagnostics/`, like `DiskWrites`, provided in `BackendLive`.
   Take numbers about processes from `ProcessMeter`, which shares one system read.
2. **Threshold:** constants and the reading's schema in `src/contracts/application/`, like
   `disk-writes.ts`. Add the reading as a field of `ResourceUse`, its name to `ResourceName`, and
   both in `readResourceUse`. The `cake` command and the Settings request then carry it.
3. **Warning:** a check in the `checks` list of `src/domain/application/resourceUse.ts`. It
   returns a title, a message and evidence only when there is news; the record, log entry, alert and
   its setting are shared. Remembering what was already reported belongs to the resource's Service.
4. **Display:** a section in `settings-resource-use-section.tsx`, an entry in
   `settings-search.ts` and one in `settingsDestinations`.
5. **Budget:** a measurement in `resource-use.smoke.spec.ts`, which already drives a large
   profile through idle time and common actions.
