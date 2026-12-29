/**
 * Runs the check of a merge batch and writes down how it ended, also while Cake is closed.
 * `/bin/sh -c <this> <name> <directory> <log> <seconds> <script>`, as the leader of a process group.
 *
 * It writes to its directory: `awake`, the time of the last look at the clock; one `slept-<time>` for
 * each jump of the clock, with about how long the computer slept; and `end`, one line with `exit` or
 * `timeout`, the exit code, the seconds asleep in all, and the time. Without `end`, nobody knows how
 * the check ended.
 *
 * The script finds the ID of its own process in `CAKE_MERGE_CHECK`, so that the project's scripts can
 * tell that they run for the merge queue, and until when.
 *
 * The script runs in the foreground, because a shell makes background commands ignore Ctrl-C, and
 * so would every program of the check. The time limit runs beside it, and also ends the check if
 * only this process was killed.
 */
export const superviseCheck = `
# Cake first saves which process this is. If Cake ends before that, nothing starts.
IFS= read -r go || exit 0
exec </dev/null >>"$2" 2>&1
directory=$1
self=$$
stopped=
trap 'stopped=1' TERM

# Whether anything else of the group runs. This shell and the ps it starts do not count.
others() {
  set -- $(exec ps -A -o pgid= -o pid= -o ppid= -o stat= 2>/dev/null)
  while [ $# -ge 4 ]; do
    if [ "$1" = $$ ] && [ "$2" != $$ ] && [ "$2" != "$self" ] && [ "$3" != "$self" ]; then
      case $4 in Z*) ;; *) return 0 ;; esac
    fi
    shift 4
  done
  return 1
}

# Looks whether the clock jumped since the last look. The file is named by that look, so that the check
# and its time limit do not count the same sleep twice.
look() {
  time=$(date +%s)
  read -r before <"$directory/awake"
  before=\${before:-$time}
  # The step under way was awake for up to its own length.
  [ $((time - before)) -lt 10 ] || echo $((time - before - 5)) >"$directory/slept-$before"
}

# Called with how the check ended. Only the first caller goes on: the check, or its time limit.
finish() {
  if ! mkdir "$directory/ending" 2>/dev/null && [ -d "$directory/ending" ]; then return; fi
  # Somebody stopped it, for example a shutdown, so its exit code says nothing.
  if [ -z "$stopped" ]; then
    look
    slept=0
    for file in "$directory"/slept-*; do
      [ -e "$file" ] || continue
      # Empty while the time limit writes it.
      read -r seconds <"$file"
      slept=$((slept + \${seconds:-1}))
    done
    echo "$1 $2 $slept $time" >"$directory/end.new" && mv "$directory/end.new" "$directory/end"
  fi
  trap '' TERM
  if [ "$self" = $$ ]; then
    kill -KILL "$limit"
    wait "$limit"
  fi 2>/dev/null
  kill -TERM 0
  tries=35
  while [ $tries -gt 0 ] && others; do
    sleep 0.1
    tries=$((tries - 1))
  done
  kill -KILL 0
}

date +%s >"$directory/awake"
# sleep only counts while the computer is awake, and the clock goes on.
(
  trap 'stopped=1' TERM
  self=$(exec /bin/sh -c 'echo $PPID')
  left=$3
  while [ "$left" -gt 0 ] && [ -z "$stopped" ]; do
    step=5
    [ "$left" -ge 5 ] || step=$left
    sleep "$step"
    left=$((left - step))
    look
    echo "$time" >"$directory/awake"
    kill -0 $$ || stopped=1
  done
  finish timeout 0
) 2>/dev/null &
limit=$!
/bin/sh -c "export CAKE_MERGE_CHECK=\\$\\$
set -e
$4"
finish exit $?
# The time limit ends this process too.
trap '' TERM
wait "$limit"
`;
