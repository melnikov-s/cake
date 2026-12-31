# Diagnostics

Cake records enough about itself to explain a problem afterwards. Agents read it with
`diagnostics.search`; the [agent guide](../agent/diagnostics.md) covers its use. This page covers how
it works and what to keep in mind when changing Cake.

## What is recorded

| Source              | Where                                                                | Code                                                        |
| ------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------- |
| Recent operations   | Memory: up to 16,384, up to five minutes (+ bounded running entries) | `operation-recorder.ts`                                     |
| Saved traces        | `logs/traces/*.json`                                                 | `OperationTraces.ts`                                        |
| Log                 | `logs/desktop.log`, `logs/server.log`                                | `BackendLoggingLive.ts`, read by `OperationalLogs.ts`       |
| Windows and browser | The log                                                              | `src/renderer/diagnostics/`, received by `ClientReports.ts` |
| Resource incidents  | `state/resource-incidents.json`                                      | [Resource use](resource-use.md)                             |

`makeDiagnosticsLive` puts these together for the desktop app and the standalone server.
`searchDiagnostics` in `src/domain/diagnostics/` reads all of them.

Every `Effect.fn("Name")` and `Effect.withSpan("Name")` is an operation. Effect creates a span for each
anyway, and Cake's tracer keeps a small record of it.

## When a trace is saved

| Reason         | When                                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `failed`       | An entry operation failed because of a defect, a storage, system, database or connection error, or a plain `Error`. Also when callers renamed it |
| `slow`         | An entry operation took over 5 times what 95% of its runs in this process took, and over 2 seconds. Before 20 runs: over 5 seconds               |
| `stuck`        | A request, or an operation that has ended before, is open for over a minute and 3 times its slow limit                                           |
| `logged-error` | `Effect.logError` or `Effect.logFatal` inside an operation: a boundary caught something it did not expect                                        |
| `resource`     | A resource limit was crossed                                                                                                                     |

An entry operation is one that no other open operation called: a request, or a pass of a worker.

Not saved: interruption, a typed error such as "Pick a project first", a missing file, and a failure
that a caller handled. Requests that stream, and those in `long-operations.ts`, are never slow or stuck.
Add an operation there when it waits for a model, a person, a build or a download.

Saving is limited to one trace per problem an hour, 12 an hour, 48 a day and 64 KB each. The newest 60
stay. The limits are read from the file names, so a crash loop cannot get around them.

## Privacy

Annotations, log data and error messages can hold anything, so nothing is removed from them. Instead,
only known-safe values are taken:

- **Annotations and log data** (`safe-fields.ts`): numbers and booleans, and texts under a listed key
  that match the pattern of that key. Add a key only for Cake's own IDs and fixed names.
- **Errors** (`safe-error.ts`): type, code, operation, a few fixed hints and locations in Cake's own
  files. Never the message.
- **Log lines**: use a fixed title, then one object with approved scalar fields. The file logger projects that object, not arbitrary arguments, Effect annotations or formatted causes. The resource-use warning keeps the monitors’ own nested metadata, including redacted file labels. Never interpolate values into titles or span names: these are trusted code, not a redaction boundary. The console is separate. Log `{ sessionId, error: safeError(cause) }`, not a provider message, command, hold text or output.

A browser is remote and untrusted. Its reports have a strict schema with fixed shapes, 20 a minute and
200 an hour are written for all browsers together, and trace IDs in any other format are dropped.

## Keep operations connected

- **Promise code that calls back into Cake**, such as an agent with tools, loses the operation. Start it
  with `carryOperation` and run its callbacks with `runInOperationWith` from `promise-operation.ts`, not
  `Effect.runPromise`. The context that you pass it holds the log: take it with `Effect.context` where
  the integration is made. Messages logged with an empty context never reach Cake's log.
- **A failure that is renamed inside one operation** loses its origin, because Cake's errors keep only a
  message. Give the risky step a name of its own, as `atomicWriteFile` does.
- **Annotate** the ID that explains an operation, such as `sessionId`, on the entry operation.

- **Agent processes**: only the child of a built-in session, never an account probe or an agent's tools. Bind the per-open emitter to Cake's logger and capture the operation at launch. Codex and Antigravity own their children. For Claude, observe Node's child creation channel during synchronous SDK query construction and match the executable without copying any arguments. Deferred launches or a different SDK launcher may be invisible. Pi runs in-process. Never synthesize an exit from a close, a disconnect, restart or missing event.
- **Merge queue**: compare consecutive complete passes in the coordinator. Record fixed reasons, membership, deadlines and phases, never polling ticks or free-form problems. Preserve a separate publication result. Use the same session and turn IDs as admission.
- **Dictation**: keep startup and failure metadata. Drop routine focus and voice-decision chatter from the file, keep every start and end of listening, sample other repeated info by step and reason every five minutes, and distinguish failure stage/code. Every `Voice mode` line is kept too, except repeated `empty` and `ignored` speech. Most other repeated titles and stable fields get one line per minute (256 keys per runtime); lifecycle transitions and independently limited client reports are not collapsed.

## Limits

The ring charges 320 bytes per record plus name, field and error costs. It evicts at **5.5 MiB of charges**, plus at most 512 KiB of charges for still-running entries that fell out. Counts and charges are enforced, not a V8 heap or RSS ceiling. Duration histograms (1,000 names), trace requests (16), live Effect spans, temporary search/snapshot allocations and logger buffers are separate. Before batching, cap pending UTF-8 lines at 256 KiB plus one in-flight batch. Flush in one append when possible. No idle log or quota writes. Abrupt termination can lose the last 250 ms or an in-flight write.

| Producer                            | Rolling file content | Write budget                                                                              |
| ----------------------------------- | -------------------- | ----------------------------------------------------------------------------------------- |
| Operational log                     | 4 × 2 MiB per host   | 2 MiB per host per UTC day; reserve the final quarter for transitions and warnings/errors |
| Shutdown receipts                   | 4 × 256 KiB per host | 256 KiB per host per UTC day                                                              |
| Traces including resource snapshots | 60 × 64 KiB          | 48 × 64 KiB per rolling 24 h                                                              |
| Resource incidents                  | 20, 1 MiB together   | 2 MiB per UTC day including rewrites; further reports remain in memory                    |

With both host log sets and one profile's traces/incidents that is **22.75 MiB retained**, and 4.5 MiB/day of logs plus 3 MiB/24 h of traces and 2 MiB/day of incident writes. Limits are on logical payloads, not SSD traffic. A log file holds one UTC day: rotate on the next day's first write. Its first line gives its day and its size what that day has used, also after a restart. Never use the mtime for that: a file from before daily rolling holds many days, and charging it to today stops the log until the next UTC day. Incident counters live in the same atomic replacement. No counter sidecar. Single writer per file set assumed: overlapping hosts sharing state, clock changes, lost writes, manual log removal, oversized legacy files until rotation, failed pruning and temporary files can affect the totals. These are not limits on the whole profile: separate resource monitor histories, application state, transcripts, worktree check output, crash reports, console redirection and filesystem overhead aren't included.

When a limit first drops a line, the operational log writes `Cake log limit reached` as a warning, with `routineOnly=true` at three quarters and `routineOnly=false` at the full limit. 256 bytes are kept free for the second one, so the file stays within 2 MiB. After a restart the notice can appear again; the first one of the day counts. `searchDiagnostics` reads these lines and reports the rest of that UTC day as a gap. An error after the full limit is not recorded. Repeats that were collapsed and bursts over the 256 KiB buffer leave no notice, and neither do shutdown receipts.

## Recorder measurement

In a Node 24.9.0 process after warmup and explicit GC, 30,001 sequential `Busy.session` spans left 16,384 plain records (5,636,096 charged bytes, 9,607,560 bytes of heap growth). With distinct 160- and 700-character fields and a counter per span, 2,312 remained (5,766,128 charged bytes, 9,061,984 bytes of heap growth). These are two observations of `heapUsed` deltas, including Effect and VM overhead, not upper bounds. The idle-backend test checks writes separately; the logger test sends 301 dictation events and keeps three lines under 1 KiB.

## Historical measurements

Measured on December 26, 2026, on an Apple silicon Mac:

| What                                         | Without recording | With recording |
| -------------------------------------------- | ----------------- | -------------- |
| CPU per operation                            | 4.6 µs            | 5.1 µs         |
| CPU per failing operation                    | 9 µs              | 46 µs          |
| Idle app with a large profile, CPU of a core | 1.0%, 1.0%        | 0.8%, 1.3%     |
| The same, memory                             | 515, 441 MB       | 476, 415 MB    |
| The same, counted disk writes in 65 seconds  | 0 bytes           | 0 bytes        |
| The same, all disk writes in 65 seconds      | 16 KB             | 16 KB          |

The app was measured twice each way; the differences are noise. That earlier recorder measured about 3.7 MB full; this is not a measurement of today's heap. An idle Cake runs about 36 operations a second.

`tests/app/backend/disk-write-budget.test.ts` runs with recording on. `tests/electron/diagnostics-search.smoke.spec.ts`
plants a backend failure, a slow operation, a window error and a failing browser request, and explains each
with the command alone.
