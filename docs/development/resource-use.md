# Resource use

Cake measures what it uses itself, warns when that is far above normal, and has tests that
fail when it regresses. Disk writes are the only resource so far.

- **People:** Settings → **Resource use**.
- **Agents:** `settings.resources.get` returns the same numbers.
- **Logs:** `Excessive resource use` in `desktop.log` or `server.log`, once per problem.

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
- Reading macOS's count takes 73 ms in a separate `osascript` process, which writes nothing.
  It runs every 10 minutes and when someone opens the page: about 12 seconds of CPU a day.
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
`window-state.json` and `session-families.json`, because a real change still rewrites the whole
file. The idle checks allow no exceptions. Remove an entry when its file is stored in parts; do
not add one to make a new writer pass.

## Add a resource

1. **Sampling:** a Service in `src/services/diagnostics/`, like `DiskWrites`, provided in `BackendLive`.
2. **Threshold:** constants and the reading's schema in `src/contracts/application/`, like
   `disk-writes.ts`. Add the reading as a field of `ResourceUse` and in `readResourceUse`.
   The `cake` command and the Settings request then carry it.
3. **Warning:** a check in the `checks` list of `src/domain/application/resourceUse.ts`. It
   returns a title, a message and evidence only when there is news; the log entry and notice
   are shared. Remembering what was already reported belongs to the resource's Service.
4. **Display:** a section in `settings-resource-use-section.tsx`, an entry in
   `settings-search.ts` and one in `settingsDestinations`.
5. **Budget:** a measurement in `resource-use.smoke.spec.ts`, which already drives a large
   profile through idle time and common actions.
