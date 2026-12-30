# Resource use

Cake measures its own memory, CPU, disk writes and network traffic, and notices freezes and helper
processes that it left behind. It warns when something is far above normal, records what was going on,
and has tests that fail when idle use regresses. It never stops a process and never starts an
investigation by itself.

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
with `CAKE_SMOKE_RESOURCE_LIMITS`, which only works with `CAKE_ELECTRON_SMOKE=1`.

## Alerts and records

**Alert me when Cake uses too much or freezes** (`execution.resourceAlerts`, on by default) covers
everything on this page. An alert is a notice in Cake and a system notification when Cake is not in front. Off stops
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

**Investigate**, on the alert and in Settings, opens the Project Chat of the registered project with
Cake's source and adds the record to its message field, below what is already there. The user sends it.
Without such a project it opens Cake Chat. `cakeSourceProject` finds the project by its `package.json`:
the name `cake` and the export `./integration-sdk`. With several checkouts it takes the first one
registered. A Project Chat only reads, so the message asks it to delegate a fix to a Project Session.

What a profile cannot explain, and whether `operations` helps:

- **A thread that is completely blocked** cannot be profiled. [Freezes](#freezes) reads its stack
  instead.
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

## Network

### What is counted

Node announces every socket it creates in Cake's main process (`net.client.socket` and
`net.server.socket`), also below `fetch`, TLS, WebSockets and HTTP/2. Each socket counts its own bytes.
`network-meter.ts` adds those counts up. It compares the addresses of a connection's two ends and looks at
nothing else. No address, URL, header or content is kept or logged.

Traffic inside the computer is left out: pipes, `localhost`, and connections to the computer's own address
in a network, where both ends have the same address. A virtual machine or container on this computer has an
address of its own, so its traffic is counted.

| Shown as                                            | Traffic                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------- |
| Opened by Cake                                      | Models, web tools, MCP servers over HTTP, model catalogs, downloads |
| Of that, while no agent worked and nobody used Cake | The same in idle minutes, which are judged as for [CPU](#limits)    |
| Phones, browsers and other desktops                 | Connections that Cake's own server accepted                         |

Not counted:

- **Chromium's network process:** browser pages, VS Code, widgets, and Cake's check for a new version.
  Cake's windows load their files from disk.
- **Other processes:** Claude Code, Codex, Antigravity, `git` and every command. An agent that runs inside
  Cake is counted, and cannot be told apart from Cake.
- **Overhead:** TLS handshakes and encryption, TCP headers and retransmissions. A small request can be
  several kilobytes more on the wire. In a TLS connection through a proxy the encrypted bytes are counted.

macOS's `nettop` was tried as a second source. It forgets a connection when it closes, so a count once
a minute misses nearly everything.

### Limits

Within the last 24 hours. Older hours are kept as a whole, so the day includes up to one hour more:

- **Background: 5 GB** in idle minutes. An idle Cake received 83 KB when it started and nothing in
  the minutes after that. All speech models together are 1.1 GB. One megabyte every 15 seconds passes the limit in
  21 hours, one every second in 84 minutes.
- **Total: 100 GB.** Agents send their whole conversation with each request, so heavy days use many
  gigabytes. This catches an agent or a client that repeats itself without end.

These are estimates and not from days of real use. Revisit them when the history has recorded some.

## Leftover helper processes

### Which processes

Only programs that Cake runs for itself and names where it starts them: `trackNativeHelper` (Dictation,
Speech) and `trackHostedHelper` (VS Code, Codex, Antigravity). Cake asks `ps` for the number, parent, start
time and memory of exactly those, never for names or command lines, and never lists other processes.

Once a minute, when their set has changed, Cake writes number, start time, kind and its own number to
`state/helper-processes.json`. One is left over when it is found in more than 5 checks in a row and

- **an earlier Cake started it:** number and start time still match, and its parent is no longer that
  Cake. The system gives a process a new parent when the old one ends. A reused number has another
  start time, and a helper of a second Cake still has its parent.
- **or this Cake told it to stop** (`stopping()`), and it did not.

A check runs only while the computer is awake, and a normal quit gives helpers seconds to stop, so
neither counts. Cake reports the process number and memory. Ending it is up to the user.

Not found: a helper that started less than a minute before Cake was killed, children that a helper left
behind when it ended, Claude Code (its SDK starts it), and terminals, MCP servers and commands, which
users and agents may keep running on purpose. On Windows the section is left out.

## Freezes

### How they are found

- **Main process:** `freeze-watch-program.js` runs in a thread of its own. The main thread adds to a
  shared number once a second, and the thread counts its own seconds without a change.
- **Windows:** the main process asks each visible window for an empty answer 2 seconds after the last
  one, and counts seconds without it. The first half minute after a start is not watched.

Counting ticks instead of comparing clocks keeps sleep out: a sleeping computer runs neither side. When
the main process is blocked it does not count for windows either.

Two seconds before the limit Cake reads the stack: of the main thread with `new Error().stack` through
Node's inspector, of a window with Electron's `collectJavaScriptCallStack`. Both work while a loop runs.
A blocking call into native code answers when it returns to its caller.

`own-code.js` reduces a stack before anything keeps it or writes it down: in the watching thread for the
main process, in the main process for a window. It keeps places in Node, and in `out/`, `src/` and
`node_modules/` below the directory that this Cake runs from, and builds them anew from the function's name,
the path, line and column. A query is cut off. Any other frame is dropped, also one in a directory that only
looks like Cake's.

Chromium gives a window's stack only to a document that allows it. `allowWindowStacks` adds that permission
to Cake's own windows, not to other files that open in the same session.

A freeze counts, alerts and is recorded only if Cake caused it: a place in Cake's files or packages was
found, or the process computed for at least half of the time. Otherwise it is listed as not counted and
logged. An open menu, a system dialog and a computer without free processor time look like that.

Places in Node alone do not count, because Electron's native code calls Node too. In Electron's source,
saving a file from the developer tools opens a dialog that blocks the main process. A freeze recorded while
a trace was being saved, on December 30, 2026, held only `WebContents.emit node:events` and no processor
time. That the dialog caused it is inferred from the times. When Cake itself waits in a Node function,
such as `execFileSync` or `readFileSync`, Cake's place is further down the stack. `ownCode` keeps six
places and always one of Cake's among them, if there is one.

If the main process never recovers, the thread has already written `state/unfinished-freeze.json`. The next
start turns it into a record and deletes it. A file with anything but such places is deleted unused.

`state/freezes.json` keeps at most 50 freezes of the last day. The check that finds an expired one removes it
from the file. What was alerted is remembered for a week, at most 100 causes.

### Limits

**5 seconds**, once. macOS shows its waiting cursor after about 2 to 4 seconds. Seconds are whole, and a
window's can be up to 2 too few, so a window freeze under 7 seconds can be missed.

The same code alerts again only after a week without it, and at most three freezes a day alert.

### What it cannot tell

- A freeze in the first 30 seconds, of a hidden or minimized window, of one with developer tools, of a
  widget, or of a phone or browser that is connected to Cake.
- The code of a native call that returns straight to the event loop, for example one long SQLite query.
  The process was busy, so it is recorded, with the operations of those minutes. If it only waited for
  the disk, it is listed but not counted, also when only Node's own code was running.
- Whose code ran after a system dialog closed. If a function of Cake is the first to run, the pause counts.
- Pauses below the limit. Ten freezes of 4 seconds are not reported.
- A breakpoint in the main process looks like a freeze.
- A real menu, dialog and lid close were not tried: automated runs stay off the screen. Sleep was
  simulated by stopping the process for 20 seconds, the others with a thread that is idle and has no stack
  or only Node's.
- Code in packages outside Cake's directory, as in a development checkout with a linked `node_modules`.

## Cost of these three

Measured on December 28, 2026, on an Apple silicon Mac:

| What                                 | Cost                                                                    |
| ------------------------------------ | ----------------------------------------------------------------------- |
| Watching thread                      | 10 ms of CPU a minute, 11 MB of memory, 16 ms to start                  |
| Asking one window                    | 0.02 ms in each process, every 2 seconds                                |
| `ps`                                 | 7 ms a minute, and only while there is a helper to ask about            |
| Network                              | Two listeners per connection. Adding up open sockets once a minute      |
| Allowing stacks (`Document-Policy`)  | No difference in 24 window loads each way, 189 to 239 ms and 190 to 235 |
| Whole app, idle with a large profile | 1.0 to 1.2% of a core. Before these monitors it was 0.8 to 1.3%         |

`network-use.json` is written once an hour, on exit and with a warning, below 4 KB. The other files are
written when a helper starts or ends, or something froze. An idle Cake writes none of them.

## Budget checks of these three

| Check                                                        | Covers                                                                                                                                                        |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/app/services/diagnostics/ResourceMonitors.test.ts`    | Real sockets, processes and a blocked thread; idle, working, sleeping, quitting and crashing                                                                  |
| `tests/app/backend/disk-write-budget.test.ts`                | An idle backend with all monitors writes almost nothing                                                                                                       |
| `tests/electron/resource-use.smoke.spec.ts`                  | The large profile: at most 1 MB of traffic when idle, no helper that nothing needs, no freeze while idle, switching, typing and sending                       |
| `tests/electron/resource-monitors.smoke.spec.ts` (6 minutes) | Short stalls and a stopped process stay silent; planted freezes, downloads, a killed Cake and its helper are each recorded once and named; nothing is stopped |

## Add a resource

1. **Sampling:** a Service in `src/services/diagnostics/`, like `DiskWrites`, provided in `BackendLive`.
   Take numbers about processes from `ProcessMeter`, which shares one system read.
2. **Threshold:** constants and the reading's schema in `src/contracts/application/`, like
   `disk-writes.ts`. Add the reading as a field of `ResourceUse`, its name to `ResourceName`, the Service
   to `ResourceMonitors`, and the reading in `readResourceUse`. The `cake` command and the Settings request then carry it.
3. **Warning:** a check in the `checks` list of `src/domain/application/resourceUse.ts`. It
   returns a title, a message and evidence only when there is news; the record, log entry, alert and
   its setting are shared. The Service remembers what was already reported: `monitor-state.ts` has that
   and the saved file.
4. **Display:** a section in `settings-resource-use-section.tsx`, an entry in
   `settings-search.ts` and one in `settingsDestinations`.
5. **Budget:** a measurement in `resource-use.smoke.spec.ts`, which already drives a large
   profile through idle time and common actions.
