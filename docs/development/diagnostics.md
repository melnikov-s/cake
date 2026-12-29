# Diagnostics

Cake records enough about itself to explain a problem afterwards. Agents read it with
`diagnostics.search`; the [agent guide](../agent/diagnostics.md) covers its use. This page covers how
it works and what to keep in mind when changing Cake.

## What is recorded

| Source              | Where                                         | Code                                                        |
| ------------------- | --------------------------------------------- | ----------------------------------------------------------- |
| Recent operations   | Memory: the last 16,384, at most five minutes | `operation-recorder.ts`                                     |
| Saved traces        | `logs/traces/*.json`                          | `OperationTraces.ts`                                        |
| Log                 | `logs/desktop.log`, `logs/server.log`         | `BackendLoggingLive.ts`, read by `OperationalLogs.ts`       |
| Windows and browser | The log                                       | `src/renderer/diagnostics/`, received by `ClientReports.ts` |
| Resource incidents  | `state/resource-incidents.json`               | [Resource use](resource-use.md)                             |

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
- **Log lines** keep what their callers give them, as before. The command shows only the parts above, and
  the first argument when it is a text. Log a fixed text first and put the data in an object after it.
  An error of an agent or a provider can quote a prompt or a key: log `{ error: safeError(cause) }`.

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

## Cost

Measured on December 26, 2026, on an Apple silicon Mac:

| What                                         | Without recording | With recording |
| -------------------------------------------- | ----------------- | -------------- |
| CPU per operation                            | 4.6 µs            | 5.1 µs         |
| CPU per failing operation                    | 9 µs              | 46 µs          |
| Idle app with a large profile, CPU of a core | 1.0%, 1.0%        | 0.8%, 1.3%     |
| The same, memory                             | 515, 441 MB       | 476, 415 MB    |
| The same, counted disk writes in 65 seconds  | 0 bytes           | 0 bytes        |
| The same, all disk writes in 65 seconds      | 16 KB             | 16 KB          |

The app was measured twice each way; the differences are noise. A full record takes about 3.7 MB. Traces can
write at most 3 MB a day. An idle Cake runs about 36 operations a second.

`tests/app/backend/disk-write-budget.test.ts` runs with recording on. `tests/electron/diagnostics-search.smoke.spec.ts`
plants a backend failure, a slow operation, a window error and a failing browser request, and explains each
with the command alone.
