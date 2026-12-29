import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Context } from "effect";
import type { LimitShell } from "../../integration-sdk";

/** The shells of permanent chats and their side chats. */
export class ChatShells extends Context.Service<ChatShells, { readonly limit: LimitShell }>()(
  "cake/services/cake-chats/ChatShells",
) {}

/** The longest that a shell command in a permanent chat may run. */
export const chatCommandSeconds = 30;

const stopped = (seconds: number) =>
  `Cake stopped this command and everything it had started: no command in this chat may run longer than ${seconds} seconds. Don't run it here again. Slow reading belongs in a subagent (subagents.start). Checks, builds, measurements and scripts belong in a separate session (sessions.create).`;

/** For an agent that hears only the exit code when a command in the background ends. */
export const backgroundLimitNote =
  "The time limit of this chat also holds in the background. If this command is still running then, Cake stops it: it ends with exit code 124, and its output says why.";

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * Runs the real shell with the same arguments and watches it. An agent runs its commands with this
 * program, so nothing it can say to its tools changes the limit: a longer timeout, the background,
 * `&`, `nohup` or `exec`. What a command leaves behind counts as the command, or the agent would
 * never hear that it was stopped. Only a process that has left both its parent and its process
 * group, as a daemon does, gets away.
 */
const script = (shell: string, seconds: number, terminalOnly: boolean) => `#!/bin/sh
${terminalOnly ? `[ -t 1 ] || exec ${quote(shell)} "$@"\n` : ""}trap 'stop 124' ALRM
trap 'stop 143' TERM INT HUP
# dash gives a command in the background /dev/null as input, so the input comes from a copy.
# Without an open input there is nothing to copy, and the command would not start.
{ true 9<&0; } 2>/dev/null || exec </dev/null
{ ${quote(shell)} "$@" <&9 9<&- & } 9<&0
shell=$!
exec 2>/dev/null
PATH=/usr/bin:/bin
# If this program was killed, the timer ends what is left of its group. dash takes \`--\` only
# after \`-s\`.
(
  trap 'kill $nap; exit' TERM
  sleep ${seconds} &
  nap=$!
  wait $nap
  kill -ALRM $$ || kill -s KILL -- -$$
) </dev/null >/dev/null &
timer=$!

# The shell with all it started, and what is still in this group after its parent ended.
running() {
  processes=$(ps -Ao pid=,ppid=,pgid=) || return
  printf '%s\\n' "$processes" | awk -v self=$$ -v shell=$shell '
    { parent[$1] = $2; group[$1] = $3 }
    END {
      for (pid in parent) {
        found = group[pid] == self
        for (at = pid; at > 1 && at in parent; at = parent[at]) {
          if (at == shell) { found = 1; break }
          if (at == self) { found = 0; break }
        }
        if (found) print pid
      }
    }'
}
explain() {
  [ "$1" -ne 124 ] || printf '\\n%s\\n' ${quote(stopped(seconds))}
}
stop() {
  trap '' ALRM TERM INT HUP
  kill $timer
  signal=TERM
  for attempt in 1 2 3 4 5 6 7 8; do
    # A sandbox can forbid ps. The group is then all that can be ended, this program included.
    left=$(running) || { explain "$1"; kill -s KILL -- -$$; }
    [ -n "$left" ] || break
    [ $attempt -lt 5 ] || signal=KILL
    kill -$signal $left
    sleep 0.2
  done
  explain "$1"
  exit "$1"
}

wait $shell
status=$?
while :; do
  # Without ps, the timer stays to end what may be left.
  left=$(running) || exit $status
  [ -n "$left" ] || break
  sleep 0.2
done
trap '' ALRM TERM INT HUP
kill $timer
exit $status
`;

/**
 * Makes the programs that stand in for a shell. They stay in `directory`, because an agent that
 * no longer finds its shell may quietly take another one.
 */
export const makeLimitShell =
  (directory: string, seconds: number): LimitShell =>
  async (shell, { terminalOnly = false } = {}) => {
    const source = script(shell, seconds, terminalOnly);
    const version = createHash("sha256").update(source).digest("hex").slice(0, 16);
    // Agents tell the kind of shell by its name.
    const program = join(directory, version, basename(shell));
    const current = await readFile(program, "utf8").catch(() => undefined);
    if (current === source) {
      await chmod(program, 0o700);
      return program;
    }
    await mkdir(join(directory, version), { recursive: true, mode: 0o700 });
    const temporary = `${program}.${randomUUID()}`;
    await writeFile(temporary, source, { mode: 0o700 });
    await rename(temporary, program);
    return program;
  };
