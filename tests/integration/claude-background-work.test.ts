import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backendBundle } from "./fixtures/backend-bundle";

const run = promisify(execFile);
const backend = backendBundle("claude-background-backend");

/**
 * The scenarios of each backend. They mostly wait to see that nothing happens, so the backends of a
 * group run at the same time, each with a home and a project of its own. The groups take turns,
 * because all seven beside the backends of other files bring a Mac with 16 GB to a memory warning.
 */
const shares = [
  ["resumed", "late", "served", "failing", "cut", "halted"],
  ["quick", "chained", "lost", "crashed", "dismissed", "resolved"],
  ["settling", "fixed", "silent", "unheard", "revoked", "interrupted"],
  ["unsaid", "vanished", "joined", "ended", "restarted"],
];
/** Whatever decides over landing, once more through the merge queue. */
const queueShares = [
  ["resumed", "late", "lost", "silent", "failing", "revoked"],
  ["chained", "served", "vanished", "returned", "cut"],
  ["managed", "steered", "unsaid", "unheard", "restarted"],
];

let directory = "";
let backends: { direct: Promise<string>; queue: Promise<string> };

async function runBackend(share: readonly string[], env: Record<string, string>) {
  const home = await mkdtemp(join(directory, "home-"));
  const { stdout } = await run(process.execPath, [backend()], {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      CAKE_HOME: home,
      CAKE_FAKE_CLAUDE_PROGRAM: join(process.cwd(), "tests/fixtures/fake-claude.ts"),
      PI_CODING_AGENT_DIR: join(home, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
      CAKE_TEST_SCENARIOS: share.join(),
      ...env,
    },
    timeout: 590_000,
  });
  return stdout;
}
const runAll = async (all: readonly (readonly string[])[], env: Record<string, string> = {}) =>
  (await Promise.all(all.map((share) => runBackend(share, env)))).join("");

beforeAll(async () => {
  directory = await mkdtemp(join(process.cwd(), ".headless-node-test-"));
  const direct = runAll(shares);
  const queue = Promise.allSettled([direct]).then(() =>
    runAll(queueShares, { CAKE_TEST_MERGE_QUEUE: "1" }),
  );
  backends = { direct, queue };
  // Each suite below reports the failures of its own backends.
  await Promise.allSettled([direct, queue]);
}, 600_000);
afterAll(() => rm(directory, { recursive: true, force: true }));

const outcomeOf = (output: string, name: string) =>
  output.split("\n").filter((line) => line.startsWith(`background-${name}-`));

describe("a delegated task whose command goes on after its turn", () => {
  let output = "";
  beforeAll(async () => {
    output = await backends.direct;
  });

  it.each([
    ["no-report", "sends no reply yet"],
    ["no-request", "asks the user for nothing"],
    ["status", "is shown as waiting to agents"],
    ["readiness", "is accepted as ready in the turn that resumes it"],
    ["resumed", "lands with the report of that turn"],
    ["quick", "goes on in a late turn if the command ended within the first one"],
    ["settling", "goes on in a late turn if the command ended while the first one settled"],
    ["late", "goes on in a turn that begins long after the command ended"],
    [
      "chained",
      "is accepted as ready after several turns of Claude's own, one with a report in it",
    ],
    ["fixed", "lands with the commit of its last turn, although an earlier one declared it too"],
    ["failing", "fails, and never lands, if the turn that resumes it fails"],
    ["interrupted", "never lands if the turn that resumes it is interrupted"],
    ["crashed", "fails, and never lands, if Claude Code crashes in the turn that resumes it"],
    ["ended", "is finished if the command ends and nothing resumes it"],
    ["lost", "is finished, but no longer ready, if Claude Code crashes"],
    ["before-restart", "is unfinished until Cake quits"],
    ["restarted", "is finished, but no longer ready, after a restart of Cake"],
    ["served", "is finished once Claude Code has ended a server at its time limit"],
    ["unsaid", "goes on in a late turn also if Claude Code doesn't tell its state"],
    [
      "silent",
      "fails visibly, and never lands, if nothing tells whether a turn follows a time limit",
    ],
    ["vanished", "fails visibly, and never lands, if its server is gone without a word"],
    ["cut", "takes no turn if it is stopped between the end of its server and that turn"],
    ["unheard", "takes no turn then either if Claude Code doesn't answer the Stop"],
    ["halted", "is stopped by the user together with its command"],
    ["dismissed", "is stopped by the user together with its agent"],
    ["resolved", "can be resolved, and then no longer waits"],
    ["revoked", "never lands if it is stopped after it declared readiness"],
    ["joined", "goes on after another message, and still lands"],
  ])("%s %s", (name) => {
    expect(outcomeOf(output, name)).toEqual([`background-${name}-ok`]);
  });
});

describe("such a task in a project with a merge queue", () => {
  let output = "";
  beforeAll(async () => {
    output = await backends.queue;
  });

  it.each([
    ["readiness", "is accepted without a claim that its checks passed"],
    ["resumed", "joins once the turn that resumed it has ended, and merges"],
    ["late", "joins only after a turn that begins long after the command ended"],
    ["chained", "joins only after the last of several turns of Claude's own"],
    ["failing", "never joins if the turn that resumes it fails"],
    ["lost", "never joins if Claude Code crashes"],
    ["served", "joins only after the turn that follows a time limit"],
    ["steered", "joins and merges if another message joined its first turn"],
    ["unasked", "asks the user for nothing while the queue checks it"],
    ["unsaid", "joins after a late turn also if Claude Code doesn't tell its state"],
    ["silent", "never joins on a guess after a time limit, and merges once it is declared again"],
    [
      "vanished",
      "never joins on a guess if its server is gone, and merges once it is declared again",
    ],
    ["cut", "never joins if it is stopped between the end of its server and the next turn"],
    ["unheard", "never joins then either if Claude Code doesn't answer the Stop"],
    ["revoked", "never joins if it is stopped after it declared readiness"],
    ["returned", "joins again only after the tests that its repair left running"],
    ["managed", "is out of a merge manager's reach until it is done, also after a correction"],
    ["restarted", "never joins after a restart of Cake"],
  ])("%s %s", (name) => {
    expect(outcomeOf(output, name)).toEqual([`background-${name}-ok`]);
  });
});
