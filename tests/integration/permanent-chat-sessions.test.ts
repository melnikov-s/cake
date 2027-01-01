import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { backendBundle } from "./fixtures/backend-bundle";

const run = promisify(execFile);
const backend = backendBundle("permanent-chat-backend");

it.concurrent.each([
  ["sessions", "goes on over changing Pi and Claude sessions, and after a restart"],
  ["instructions", "tells a running session what the user changed, without a new prompt"],
  ["skills on Pi", "keeps skills and temporary instructions active until they are closed"],
  ["skills on Claude", "keeps skills and temporary instructions active until they are closed"],
  ["interruptions", "handles reports, steering, side chats, and a restart during a reply"],
  ["background results", "shows, flags or asks about each result that no user message brought"],
  ["waiting on Pi", "sends what waits behind a report's turn, the user's messages first"],
  ["waiting on Claude", "sends what waits behind a report's turn, the user's messages first"],
  ["artifacts", "shows what its agent presents, on Pi and Claude, also after a restart"],
  ["widget templates", "uses the widget template of a skill in its own folder, and no other"],
  ["Cake's templates", "shares a saved widget template with every other chat, on Pi and Claude"],
  ["look at this", "sees the current state of a linked widget, on Pi and Claude, and of no other"],
  ["chosen models", "builds widgets with a model the user names, on Pi and Claude, and no other"],
  ["spoken", "saves what the agent says while it works, and files its answers to reports"],
  ["agents", "remembers what its agent and its workers said to each other, on Pi and Claude"],
  ["answers", "answers sessions in the thread of their question, also after a restart"],
  ["fresh subagents", "answers from a subagent's report, and remembers both, on Pi and Claude"],
  ["memory recall", "has a cheap model look in memory, now or in the background"],
  ["pi-limit", "ends a reply in its session, unless the model holds no more"],
  ["claude-limit", "goes on in a new Claude session at its limit, and never lets Claude compact"],
  ["voice mode", "tells global Cake Chat in each new session that voice mode is on, and only then"],
  ["talking on Pi", "talks by its own instructions, lets the user go first and loses nothing"],
  ["talking on Claude", "talks by its own instructions, lets the user go first and loses nothing"],
  ["plan-limit", "goes on with GPT at Claude's plan limit, and back after the reset"],
  ["chatgpt-limit", "repeats what ChatGPT refused, and says what it gave up on, once"],
  ["latest messages", "gives each new session the end of the conversation, whatever started it"],
  ["model-switch", "asks before a switch by hand ends the work of the old model"],
  ["slow-claude", "waits for a slow Claude start, and never sends a message that failed"],
  ["late steering", "sends steering that Antigravity finished without reading, once"],
  ["attachments on Pi", "remembers comments and attachments, also without text"],
  ["attachments on Claude", "remembers comments and attachments, also without text"],
  ["opened to-dos on Pi", "shows that the user opened a to-do, not its prompt for the agent"],
  ["opened to-dos on Claude", "shows that the user opened a to-do, not its prompt for the agent"],
  ["removed to-dos", "brings back a to-do whose message never ran, also after a restart"],
  ["reports on Pi", "says which subagent a report is from, live and after a restart"],
  ["reports on Claude", "says which subagent a report is from, live and after a restart"],
  ["import", "opens with its dialogue from Pi Durable, once, also when another import fails"],
  ["lookups", "asks the agent to judge long lookups again, on Pi and Claude"],
  ["command limit", "stops slow commands with their processes, on Pi and Claude, and nothing else"],
  ["forks", "starts side chats and subagent forks from its session"],
])(
  "one permanent chat (%s) %s",
  async (part) => {
    const home = await mkdtemp(join(process.cwd(), ".headless-node-test-"));
    try {
      const { stdout } = await run(process.execPath, [backend()], {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          CAKE_HOME: home,
          CAKE_FAKE_CLAUDE_PROGRAM: join(process.cwd(), "tests/fixtures/fake-claude.ts"),
          CAKE_FAKE_AGY_PROGRAM: join(process.cwd(), "tests/fixtures/fake-agy.ts"),
          PI_CODING_AGENT_DIR: join(home, "pi"),
          PI_CODING_AGENT_SESSION_DIR: "",
          CAKE_TEST_PART: part,
        },
        timeout: 110_000,
      });
      expect(stdout).toContain("permanent-chat-backend-ok");
    } finally {
      // Projected artifact files are read-only.
      await run("chmod", ["-R", "u+w", home]);
      await rm(home, { recursive: true, force: true });
    }
  },
  120_000,
);
