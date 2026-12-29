/* global process */
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

export function identity(pid) {
  const result = spawnSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

/**
 * Whether two `identity` texts can name the same start. `ps` prints it in the caller's language and
 * time zone, which differ between runs. The seconds and the minute within a quarter hour do not.
 */
export function sameIdentity(left, right) {
  if (left === right) return true;
  const start = (text) => {
    const time = /\d+:(\d\d):(\d\d)/.exec(text);
    return time && (Number(time[1]) % 15) * 60 + Number(time[2]);
  };
  const time = start(left);
  return time !== null && time === start(right);
}

/** Whether this process runs somewhere below `pid`. */
export function hasAncestor(pid) {
  let parent = process.ppid;
  while (parent > 1) {
    if (parent === pid) return true;
    const result = spawnSync("ps", ["-p", String(parent), "-o", "ppid="], { encoding: "utf8" });
    if (result.status !== 0) return false;
    parent = Number(result.stdout.trim());
  }
  return false;
}

/**
 * The process of the merge check that this command belongs to. Cake's merge queue names it in
 * CAKE_MERGE_CHECK when it runs the project's check command. The variable alone proves nothing: it
 * could have been copied, or outlive the check in something that the check started.
 */
export function mergeCheckProcess() {
  const pid = Number(process.env.CAKE_MERGE_CHECK);
  if (!Number.isSafeInteger(pid) || pid <= 1) return undefined;
  // A shell can turn into its last command.
  return pid === process.pid || hasAncestor(pid) ? pid : undefined;
}

function memberStates(pid, error) {
  const result = spawnSync("ps", ["-axo", "pgid=,stat="], { encoding: "utf8" });
  if (result.status !== 0) throw error;
  return result.stdout.split("\n").flatMap((line) => {
    const [group, state] = line.trim().split(/\s+/);
    return Number(group) === pid && state ? [state] : [];
  });
}

const isZombie = (state) => state.startsWith("Z");
/** Darwin marks a process that is exiting with E. It takes no signal anymore and needs none. */
const isExiting = (state) => isZombie(state) || state.includes("E");

export function groupAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    // Darwin may report EPERM for an already disappearing group. Only a
    // successful membership probe proving no live members makes that benign.
    if (error.code === "EPERM") return !memberStates(pid, error).every(isZombie);
    throw error;
  }
}

function signalGroup(pid, expectedIdentity, signal) {
  // The shim/bootstrap normally stays group leader until cleanup. If its PID
  // has been reused, never signal that new process's group. An absent leader
  // can still have surviving descendants in the original group.
  const result = spawnSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8" });
  if (!expectedIdentity || (result.status === 0 && result.stdout.trim() !== expectedIdentity))
    throw new Error(`Refusing to signal process group ${pid}: leader identity changed or unknown.`);
  if (result.status !== 0 && !(result.status === 1 && !result.stdout.trim()))
    throw new Error(`Cannot verify process group ${pid} before ${signal}.`, {
      cause: result.error,
    });
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error.code === "ESRCH") return;
    if (error.code === "EPERM" && memberStates(pid, error).every(isExiting)) return;
    throw error;
  }
}

export async function cleanupGroup(pid, expectedIdentity, signal = "SIGTERM", graceMs = 250) {
  if (groupAlive(pid)) {
    signalGroup(pid, expectedIdentity, signal);
    await delay(graceMs);
    if (groupAlive(pid)) signalGroup(pid, expectedIdentity, "SIGKILL");
  }
  while (groupAlive(pid)) await delay(50);
}
