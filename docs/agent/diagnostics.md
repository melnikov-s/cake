# Diagnostics

`diagnostics.search` finds out what Cake itself was doing when something failed, was slow or got stuck. It reads what Cake already recorded, so nothing has to be reproduced. It covers Cake, not the user's code or the commands an agent runs, and it never changes anything.

## Start short, then open one entry

```json
{ "command": "diagnostics.search", "input": { "since": "2026-12-26T10:15:00Z", "until": "2026-12-26T10:25:00Z" } }
{ "command": "diagnostics.search", "input": { "id": "20261226T102030123Z-1a2b3c4d-9f3e" } }
```

The first call lists problems, newest first. The second shows one in full: the operations as a timeline, where the time went, what ran at the same time, and the log lines of the same trace.

Filters can be combined: `since`, `until`, `kinds`, `trace`, `sessionId`, `operation`, `error`, `level`. `operation` and `error` match part of a name, such as `projectSessions.start`, `StorageError`, `ENOSPC` or a file in a code location.

| Kind        | What it is                                                                                            | Kept                                                          |
| ----------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `log`       | Cake's log, with errors, crashes and failed requests from its windows and the browser version         | Up to 8 MiB for each host, four UTC days with activity        |
| `trace`     | The operations around a failure, a slow or stuck operation, or a crossed resource limit               | The newest 60                                                 |
| `incident`  | Too much memory, CPU or disk writing, with its evidence                                               | The newest 20                                                 |
| `operation` | What Cake did in the last five minutes, from memory. Only with `kinds: ["operation"]` or a `trace` ID | Until Cake quits; less than five minutes when it is very busy |

## When the log is cut off

Each host's log takes 2 MiB per UTC day. Routine info entries stop at three quarters of that; the rest is for warnings, errors, and session, merge and agent process entries. If a limit was reached in the time you search, the result has a `gap` line (`gaps` in JSON) with the log and the time from which entries are missing, until the UTC day ends:

```text
gap: desktop.log reached its daily size limit at 2026-12-26T10:00:00.000Z. Until 2026-12-27T00:00:00.000Z, entries were left out, errors too, so missing entries prove nothing.
```

Then do not conclude from "0 entries" that nothing went wrong. Saved traces and incidents have limits of their own and can still cover that time. The gap for info entries is only shown when the search includes them. Logs written by Cake builds from before this notice existed have no `gap` line: if a log has no entries at all for hours in which Cake was in use, treat that as unknown too.

## Follow a session through a restart

```json
{
  "command": "diagnostics.search",
  "input": { "sessionId": "10000000-0000-4000-8000-00000000000a", "since": "2d", "order": "oldest" }
}
```

Start with the Cake session ID, not the provider's transcript name. Use `turnId` for one input and its readiness, `batchId` to follow the batch across sessions, or `pid` to isolate a process. These three filters select log lines. Bound the time too: the OS reuses PIDs. For an active session, add `kinds: ["operation"]` to find the annotated spans in memory.

A stop of a turn, a request to stop a process, an observed exit, a closed runtime and a resolved session are different events. `stopRequest=cake` means Cake asked before it observed the exit. Even SIGKILL cannot tell who sent it or prove memory pressure. No exit entry means **unknown**. Check nearby resource incidents separately; recording can end before the process does.

A merge decision records changes, not every pass. `reason=timer` shows a UTC deadline. The batch can start sooner if `readySessions` reaches `triggerSessions` or no eligible workers remain. `waits-for-start` needs the user, and `session-busy` needs the session to go idle. A batch start is not proof of landing.

## Follow one action

A click or key press in a window gets a trace ID. The requests it starts, the operations and log lines behind them and errors in that window carry the same ID. Pass it as `id` for the whole story, or as `trace` for the list. `cake.action=click button` names the kind of control, never its label.

Something slow that you can repeat: do it once, list `{"kinds":["operation"],"operation":"<request>"}`, then open its trace.

## What it does not say

- Error messages, chat text, paths, URLs and command output are never in a trace and never shown here. An error has a type, a code and code locations in Cake's built files. A log entry's detail names the log file and says how many values it left out.
- An operation that waits, for example for a git process or a model, shows how long, not what the other side did.
- Expected refusals and cancellations save no trace. Refused requests are in the log as `Window request failed`.
- A chat that could not show an item, or could not apply an update, is in the log as `Conversation problem`, with its `sessionId` and, for an item, its `partId`. The chat itself shows what was wrong.
- A widget that stopped or did not load is in the log as `Widget stopped`, with its `artifactId` and the `phase` it was in: `opening`, `downloading`, `starting` or `running`. Only `running` points at the widget's own code; the others are usually the connection.
- The same problem is saved once an hour. `repeated N times before` counts the rest.
