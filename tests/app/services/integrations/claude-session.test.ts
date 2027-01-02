import { observedSnapshot, observedState } from "../../../helpers/observed-snapshot";
import { processState as until } from "../../helpers/process-state";
import type { ConversationSnapshot } from "../../../../src/contracts/conversations/session-contract";
import { answersBeforeLast } from "../../../../src/domain/subagents/subagentAnswers";
import { createHash } from "node:crypto";
import { appendFile, chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Queue, Stream } from "effect";
import { afterEach, expect, vi } from "vitest";
import { decodeContextInspection } from "../../../../src/contracts/conversations/context-inspection";
import { encodeCrossSessionMessage } from "../../../../src/contracts/conversations/cross-session-message";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import type { CakeIntegration, IntegrationInput } from "../../../../src/integration-sdk";
import claude from "../../../../src/services/integrations/builtin/claude/adapter";
import { withoutOwnTools } from "../../../../src/services/integrations/builtin/claude/claude";
import { CakeSessionRuntimes } from "../../../../src/services/integrations/CakeSessionRuntimes";
import { readOnlySubagentSystemPrompt } from "../../../../src/services/agent/subagent-system-prompt";
import {
  forkOriginal,
  listOriginals,
  readOriginal,
} from "../../../../src/services/integrations/history-sources";
import * as sidecar from "../../../../src/services/pi/runtime/sidecar-runtime";
import { PlanLimits } from "../../../../src/services/plan-limits/PlanLimits";
import { ProjectSessionConfiguration } from "../../../../src/services/project-sessions/ProjectSessionConfiguration";
import { RuntimeRecoveryStorage } from "../../../../src/services/storage/RuntimeRecoveryStorage";
import { SessionBindingStorage } from "../../../../src/services/storage/SessionBindingStorage";
import { SessionCardStorage } from "../../../../src/services/storage/SessionCardStorage";
import { workIn } from "../../../../src/domain/worktrees/workingDirectoryWork";
import { sessionContextCost } from "../../../../src/utils/session-context-cost";
import type { FakeClaudeState } from "../../../fixtures/fake-claude";
import { pixel } from "../../../fixtures/interactive-integration";
import { researchMarkdown, researchOrigin } from "../../../fixtures/subagent-report";
import { installFakeClaude } from "../../../helpers/fakeClaude";
import {
  inBackend,
  openIntegrationSession,
  sessionId,
  temporaryRoot,
  type ToolPart,
} from "../../helpers/integrationSession";
import { options } from "../../helpers/piRuntimeFixture";

// Every way Cake can run a Pi model for a widget. The test fails if any is reached.
vi.mock("../../../../src/services/pi/runtime/sidecar-runtime", () => {
  const model = (name: string) =>
    vi.fn(async () => {
      throw new Error(`A Pi model ran: ${name}`);
    });
  return {
    runInlineWidgetGeneration: model("generation"),
    runInlineWidgetRepair: model("repair"),
    runInlineWidgetVisualReview: model("review"),
  };
});

afterEach(() => vi.unstubAllEnvs());

const configuration = {
  integration: "cake.claude",
  provider: "claude",
  modelId: "default",
  thinkingLevel: "off",
  fastMode: false,
} as const;
const openSession = openIntegrationSession({ configuration });
type Session = Effect.Success<typeof openSession>;
const directories = (root: string) => ({
  workingDirectory: root,
  sessionDirectory: join(root, "sessions"),
});

/** A project with the fake `claude` installed for it. Each `cake` is one lifetime of Cake. */
const setup = Effect.fn("Test.setup")(function* (state?: FakeClaudeState) {
  const root = yield* temporaryRoot;
  const fake = installFakeClaude(root, state);
  // A closed program takes a moment to end, and must not write into a directory being removed.
  yield* Effect.addFinalizer(() => Effect.promise(() => fake.ended()));
  // The SDK copies a transcript inside Cake's own process, so it reads this from there.
  vi.stubEnv("CLAUDE_CONFIG_DIR", fake.config);
  const home = join(root, "home");
  yield* Effect.promise(() => mkdir(home));
  const env = { HOME: home, PATH: "/usr/bin:/bin", ANTHROPIC_API_KEY: "sk-secret", ...fake.env };
  const cake = <A, E, R>(use: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const plugin: CakeIntegration = claude(env);
      const dataDir = join(root, "data");
      yield* Effect.promise(async () => plugin.initialize?.({ dataDir }));
      return yield* inBackend(use, root, {
        ...plugin,
        open: (request) => plugin.open({ ...request, dataDir }),
      });
    });
  return { root, fake, env, cake };
});

const controls = (fake: ReturnType<typeof installFakeClaude>, subtype: string) =>
  fake
    .log()
    .flatMap(({ event, request }) =>
      event === "control" && request.subtype === subtype ? [request] : [],
    );
const sent = (fake: ReturnType<typeof installFakeClaude>) =>
  fake.log().flatMap(({ event, message }) => (event === "user" ? [message.message.content] : []));
const text = (parts: readonly UiPart[]) =>
  parts.flatMap((part) =>
    part.kind === "text" && !part.queuedInput ? [`${part.role}: ${part.text}`] : [],
  );
/** The parts of a row that must be the same however the conversation is read. */
const stable = (parts: readonly UiPart[]) =>
  parts.map((part) =>
    part.kind === "tool"
      ? { ...part, startedAt: null, durationMs: 0 }
      : part.kind === "text"
        ? { ...part, renderKey: undefined }
        : part,
  );
const runningTool = (session: Session) =>
  observedState(session.handle, session.rows, (rows) =>
    rows.some((row) => row.state === "running"),
  );
const notices = (parts: readonly UiPart[]) => parts.filter((part) => part.kind === "notice");
const queued = (session: Session) =>
  Effect.map(session.handle.pendingMessages(), ({ items }) => items.map(({ text }) => text));
const kill = (fake: ReturnType<typeof installFakeClaude>) =>
  Effect.promise(async () => {
    fake.kill();
    await fake.ended();
  });
const turnId = (index: number) => `20000000-0000-4000-8000-00000000000${index}`;
/** A message with a known ID, so that a restarted Cake can offer it again. */
const input = (index: number, text: string) =>
  ({ turnId: turnId(index), delivery: "prompt", text, attachments: [], markdown: false }) as const;
/** The same from another session, which is waiting to hear how it went. */
const delegated = (index: number, text: string) => ({
  ...input(index, ""),
  text: encodeCrossSessionMessage(text, {
    version: 1,
    messageId: turnId(index),
    threadId: turnId(9),
    sequence: 1,
    expectsResponse: true,
    sender: { sessionId: "parent", title: "Parent", kind: "project-session" },
  }),
});
/** The words of every message that reached `claude`, without Cake's context. */
const words = (fake: ReturnType<typeof installFakeClaude>) =>
  sent(fake).map((content) => String(content.at(-1).text).split("\n\n").at(-1));
/** The file that Claude Code keeps for the session. */
const transcriptOf = (fake: ReturnType<typeof installFakeClaude>) =>
  Effect.promise(async () => {
    const projects = join(fake.config, "projects");
    const [directory = ""] = await readdir(projects);
    return join(projects, directory, `${sessionId}.jsonl`);
  });
/** Waits until Cake has recorded that this many turns ended, so that a restart knows it too. */
const settledCount = ({ settledIds }: { settledIds: readonly string[] }, count: number) =>
  until(
    Effect.gen(function* () {
      const binding = yield* (yield* SessionBindingStorage).get(sessionId);
      const open = new Set((binding?.pendingTurns ?? []).map((turn) => turn.turnId));
      return settledIds.filter((id) => !open.has(id)).length;
    }),
    (recorded) => recorded >= count,
  );
/** The session and what Cake was told about each of its turns. */
const openWatched = Effect.gen(function* () {
  const settled: string[] = [];
  const settledIds: string[] = [];
  /** Why turns failed, which is what another session gets to read. */
  const failures = new Map<string, string | undefined>();
  /** Times that the sidebar was told to look again. */
  const activity = { count: 0 };
  const session = yield* openIntegrationSession({
    configuration,
    onTurnSettled: ({ turnId, outcome, result, message }) =>
      Effect.sync(() => {
        if (outcome === "failed") failures.set(turnId, message);
        settledIds.push(turnId);
        settled.push(`${turnId.at(-1)} ${outcome} ${result?.text ?? ""}`.trim());
      }),
    onTurnActivityChanged: Effect.sync(() => {
      activity.count += 1;
    }),
  });
  return { ...session, settled, settledIds, failures, activity };
});

it.live.each([{ unsaidStops: false }, { unsaidStops: true }])(
  "streams a turn with thinking, tools and a diff, and shows the same after a restart: %o",
  (state) =>
    Effect.gen(function* () {
      const { root, fake, cake } = yield* setup(state);
      const live = yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          const streamed: UiPart[] = [];
          yield* session.handle.updates.pipe(
            Stream.runForEach((update) =>
              Effect.sync(() => {
                if (update._tag === "Event" && update.event.type === "part-updated")
                  streamed.push(update.event.part);
              }),
            ),
            Effect.forkScoped,
          );
          expect(yield* session.ask("Fix the greeting")).toMatchObject({
            outcome: "complete",
            answer: "The greeting now says **Hello**.",
          });
          expect(streamed).toContainEqual(
            expect.objectContaining({ kind: "reasoning", status: "streaming" }),
          );
          expect(streamed).toContainEqual(
            expect.objectContaining({ kind: "text", role: "assistant", status: "streaming" }),
          );
          expect(streamed).toContainEqual(
            expect.objectContaining({ kind: "tool", name: "bash", state: "running" }),
          );
          // A turn's end is announced before the session list's entry is saved, and a restart can
          // come in between.
          const sessions = yield* CakeSessionRuntimes;
          yield* until(sessions.catalogEntry(directories(root), sessionId), (entry) =>
            Boolean(entry?.messageCount),
          );
          return yield* observedSnapshot(session.handle, ({ usage }) => Boolean(usage?.context));
        }),
      );
      expect(live.parts.map((part) => (part.kind === "tool" ? part.name : part.kind))).toEqual([
        "text",
        "reasoning",
        "text",
        "read",
        "edit",
        "bash",
        "text",
      ]);
      expect(live.parts.find((part) => part.kind === "tool" && part.name === "edit")).toMatchObject(
        {
          state: "success",
          diff: "@@ -1,1 +1,1 @@\n-Helo\n+Hello",
          filePath: expect.stringContaining("greeting.txt"),
        },
      );
      expect(live.usage).toEqual({
        tokens: { input: 100, output: 20, cacheRead: 50, cacheWrite: 10, total: 180 },
        cost: 0.01,
        context: { tokens: 1000, contextWindow: 200_000, percent: 0.5 },
        cache: { expiresAt: expect.any(Number), lifetimeMs: 60 * 60_000 },
      });

      yield* cake(
        Effect.gen(function* () {
          const target = { sessionId, ...directories(root) };
          const cold = yield* (yield* CakeSessionRuntimes).inspect(target);
          expect(stable(cold.parts)).toEqual(stable(live.parts));
          expect(cold.usage).toEqual(live.usage);
          // Without a Utility model nothing names a session, so its first message does.
          const listed = yield* (yield* CakeSessionRuntimes).catalogEntry(
            directories(root),
            sessionId,
          );
          expect(listed).toMatchObject({ title: "Fix the greeting", messageCount: 3 });
          const originals = yield* listOriginals(target, { sessionId });
          expect(originals.messages.map(({ role }) => role)).toEqual([
            "user",
            "assistant",
            "assistant",
          ]);
          expect(
            yield* readOriginal(target, { entryId: originals.messages[2]!.entryId }),
          ).toMatchObject({ text: "The greeting now says **Hello**." });

          // Looking at the session starts nothing except the check that finds its commands.
          const session = yield* openSession;
          const reopened = yield* session.handle.snapshot();
          expect(stable(reopened.parts)).toEqual(stable(live.parts));
          expect(reopened.usage).toEqual(live.usage);
          expect(fake.log().filter(({ args }) => args?.includes(`--resume=${sessionId}`))).toEqual(
            [],
          );
          expect(yield* session.ask("And now?")).toMatchObject({ answer: "Echo: And now?" });
          expect(
            fake.log().filter(({ args }) => args?.includes(`--resume=${sessionId}`)),
          ).toHaveLength(1);
        }),
      );
    }),
);

it.live("runs with full access and the user's settings, never their API key", () =>
  Effect.gen(function* () {
    const { root, fake, env, cake } = yield* setup();
    yield* Effect.promise(() => writeFile(join(root, "AGENTS.md"), "Always write tests."));
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* session.ask("Hello");
        yield* session.ask("Hello again");
        // A changed instruction reaches Claude once, with the next message.
        yield* Effect.promise(() => mkdir(join(root, ".agents/skills/board"), { recursive: true }));
        yield* Effect.promise(() =>
          writeFile(
            join(root, ".agents/skills/board/SKILL.md"),
            "---\nname: board\ndescription: Draw a board\n---\n",
          ),
        );
        yield* session.ask("Draw one");
        yield* session.ask("Another");
      }),
    );
    const starts = fake.log().filter(({ event }) => event === "start");
    const session = starts.find(({ args }) => args.includes(`--session-id=${sessionId}`));
    expect(session?.args).toEqual(
      expect.arrayContaining([
        "--permission-mode=bypassPermissions",
        "--allow-dangerously-skip-permissions",
        "--include-partial-messages",
        // Everything else that Claude Code has costs context in every chat.
        "--tools=Bash,Read,Edit,Write,WebSearch,WebFetch,Skill,ToolSearch,TaskStop,Monitor,ListMcpResourcesTool,ReadMcpResourceTool,ReadMcpResourceDirTool",
      ]),
    );
    // The user's own settings, hooks, skills and MCP servers all apply.
    expect(session?.args.join(" ")).not.toMatch(/setting-sources|strict-mcp-config/);
    expect(fake.log().every(({ apiKey }) => apiKey === undefined || apiKey === null)).toBe(true);
    expect(JSON.stringify(fake.log())).not.toContain("sk-secret");

    const initialize = controls(fake, "initialize").find((request) => request.sdkMcpServers);
    // On top of whatever settings Claude Code was started with, and before the first message.
    const events = fake.log().filter(({ event }) => event === "control" || event === "user");
    const applied = events.findIndex(({ request }) => request?.settings?.pluginConfigs);
    expect(events[applied]?.request.settings).toEqual({
      disableBundledSkills: true,
      syncClaudeAiSkills: false,
      enabledPlugins: { "plugin-authoring@builtin": false },
      pluginConfigs: {
        "cc-plugin-agents-md@builtin": { options: { instructionFiles: "claude-md-and-agents-md" } },
      },
    });
    // Without a reload, the skills from claude.ai would stay.
    const first = events.findIndex(({ event }) => event === "user");
    expect(
      events.slice(applied, first).some(({ request }) => request?.subtype === "reload_skills"),
    ).toBe(true);
    // Cake's prompt takes the place of Claude Code's own, which `appendSystemPrompt` would keep.
    expect(initialize.appendSystemPrompt).toBeUndefined();
    expect(initialize.systemPrompt).toHaveLength(2);
    const prompt = initialize.systemPrompt.join("\n\n");
    expect(prompt).toMatch(/^You are Claude Code, a coding agent running inside Cake/);
    // Claude Code's own question tool is gone, so nothing else tells Claude about question cards.
    expect(prompt).toMatch(/^- When a decision is the user's .*interview\.open/m);
    // Claude Code reads AGENTS.md by itself, so Cake's copy would be a second one.
    expect(prompt).toContain("mcp__cake__cake");
    expect(prompt).toContain("cake:create-integration");
    expect(prompt).not.toContain("Always write tests.");
    const messages = sent(fake).map((content) => JSON.stringify(content));
    expect(messages.map((message) => message.includes("Draw a board"))).toEqual([
      false,
      false,
      true,
      false,
    ]);

    // Without Cake's tool there is no question card to point at.
    yield* Effect.promise(async () => {
      const id = "30000000-0000-4000-8000-00000000000b";
      const settled: string[] = [];
      const bare = await claude(env).open({
        sessionId: id,
        integrationId: "cake.claude",
        nativeRef: id,
        workingDirectory: root,
        host: { resources: async () => ({ instructions: "Be kind." }) },
        emit: (event) => {
          if (event.type === "settled") settled.push(event.outcome);
        },
      });
      await bare.submit({ turnId: turnId(1), text: "Hello", delivery: "prompt" });
      await vi.waitFor(() => expect(settled).toEqual(["complete"]));
      await bare.close();
    });
    const withoutTool = controls(fake, "initialize").at(-1)?.systemPrompt.join("\n\n");
    expect(withoutTool).toMatch(/^You are Claude Code[\s\S]*Be kind\.$/);
    expect(withoutTool).not.toContain("interview");
  }),
);

it.live("gives a widget's builder only the tools and prompt that Cake passes, or refuses", () =>
  Effect.gen(function* () {
    const { root, fake, env } = yield* setup();
    yield* Effect.promise(async () => {
      await writeFile(join(root, "AGENTS.md"), "Always write tests.");
      const skill = join(root, "SKILL.md");
      await writeFile(skill, "Write trip notes.");
      const id = "30000000-0000-4000-8000-00000000000c";
      const settled: string[] = [];
      const builder = await claude(env).open({
        sessionId: id,
        integrationId: "cake.claude",
        nativeRef: id,
        workingDirectory: root,
        dataDir: join(root, "data"),
        host: {
          commandSkills: async () => [{ name: "trip-notes", description: "", path: skill }],
          resources: async () => ({ instructions: "You build one widget." }),
          tools: [
            {
              name: "write",
              description: "Write",
              parameters: { type: "object" },
              call: async () => ({ content: [{ type: "text", text: "Written." }], value: null }),
              execute: async () => null,
            },
          ],
        },
        emit: (event) => {
          if (event.type === "settled") settled.push(event.outcome);
        },
        minimalContext: true,
        onlyHostTools: true,
      });
      await builder.submit({
        turnId: turnId(1),
        text: 'Build this.\n\n{"brief":"Seats"}',
        delivery: "prompt",
      });
      await vi.waitFor(() => expect(settled).toEqual(["complete"]));
      await builder.close();
    });
    const start = fake.log().find(({ event }) => event === "start");
    const args = start?.args.join(" ");
    expect(start?.args).toContain("--tools=");
    expect(args).toContain("--strict-mcp-config");
    expect(args).toContain('"disableAllHooks":true');
    expect(args).not.toContain("--plugin-dir");
    expect(start?.instructionFiles).toBe(false);
    const listed = fake.log().find(({ event }) => event === "tools");
    expect(listed?.tools.map(({ name }: { name: string }) => name)).toEqual(["write"]);
    const { systemPrompt } = controls(fake, "initialize").at(-1);
    expect(systemPrompt.join("\n")).toBe("You build one widget.");
    expect(JSON.stringify(fake.log())).not.toContain("Always write tests.");

    // An administrator's MCP servers can't be turned off.
    const managed = join(root, "managed-mcp.json");
    yield* Effect.promise(() => writeFile(managed, "{}"));
    yield* Effect.promise(() =>
      expect(withoutOwnTools(managed)).rejects.toThrow(/administrator adds MCP servers/),
    );
  }),
);

it.live("runs a session through a company's launcher that adds its own settings", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    fake.wrap({ modelPicker: { options: [{ model: "company/fast", label: "Company Fast" }] } });
    yield* cake(
      Effect.gen(function* () {
        const { handle, ask } = yield* openSession;
        yield* handle.applyConfiguration({ ...configuration, modelId: "company/fast" });
        expect(yield* ask("Hello")).toMatchObject({ outcome: "complete", answer: "Echo: Hello" });
        expect((yield* handle.snapshot()).model).toMatchObject({ name: "Company Fast" });
      }),
    );
  }),
);

it.live("keeps Cake's copy of AGENTS.md when the user stopped Claude Code from reading it", () =>
  Effect.gen(function* () {
    const { root, fake, cake } = yield* setup();
    yield* Effect.promise(async () => {
      await writeFile(join(root, "AGENTS.md"), "Always write tests.");
      await writeFile(
        join(fake.config, "settings.json"),
        JSON.stringify({ enabledPlugins: { "cc-plugin-agents-md@builtin": false } }),
      );
    });
    yield* cake(Effect.flatMap(openSession, ({ ask }) => ask("Hello")));
    const initialize = controls(fake, "initialize").find((request) => request.sdkMcpServers);
    expect(initialize.systemPrompt[1].split("Always write tests.")).toHaveLength(2);
  }),
);

it.live(
  "continues an older conversation with its history, and doesn't repeat Cake's instructions",
  () =>
    Effect.gen(function* () {
      const { root, fake, cake } = yield* setup();
      const before = yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          yield* session.ask("Ask with your own tool");
          return (yield* session.handle.snapshot()).parts;
        }),
      );
      const started = controls(fake, "initialize").findLast((request) => request.sdkMcpServers);
      // An older Cake appended its instructions to Claude Code's prompt and noted their fingerprint
      // alone. Were the rest of today's prompt in it, every older chat would be sent them again.
      const instructions = started.systemPrompt[1];
      const notes = join(root, "data", "sessions", `${sessionId}.json`);
      const saved = JSON.parse(yield* Effect.promise(() => readFile(notes, "utf8")));
      expect(saved.instructions).toBe(createHash("sha256").update(instructions).digest("hex"));

      yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          const reopened = (yield* session.handle.snapshot()).parts;
          expect(stable(reopened)).toEqual(stable(before));
          // The question tool is gone, but what it asked is still shown as a question.
          expect(yield* session.rows).toEqual([
            expect.objectContaining({ command: "interview.open", state: "success" }),
          ]);
          expect(yield* session.ask("Go on")).toMatchObject({ answer: "Echo: Go on" });
        }),
      );
      const resumed = fake.log().find(({ args }) => args?.includes(`--resume=${sessionId}`));
      expect(resumed?.args.filter((arg: string) => arg.startsWith("--tools="))).toEqual([
        expect.not.stringMatching(/Agent|AskUserQuestion/),
      ]);
      const context = fake.log().find(({ event }) => event === "context");
      expect(JSON.stringify(context?.messages)).toContain("EU West it is.");
      expect(JSON.stringify(sent(fake).at(-1))).not.toContain("Cake's current instructions");
    }),
);

it.live("asks Claude's question on Cake's card, and keeps the answer", () =>
  Effect.gen(function* () {
    const { cake } = yield* setup();
    const rows = yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const settled = yield* session.send("Ask me where to deploy");
        const asked = yield* session.nextQuestion;
        expect(asked.record.request).toMatchObject({
          title: "Deployment",
          view: {
            fields: [
              {
                label: "Which region should this deploy to?",
                type: "select",
                options: [
                  { value: "US East", description: "Closest to the database" },
                  { value: "EU West", description: "Closest to most users" },
                ],
              },
              { label: "What should run afterwards?", multiple: true },
            ],
          },
        });
        yield* session.respond(asked, {
          cancelled: false,
          value: { region: "EU West", checks: ["Smoke tests", "a dry run"] },
        });
        expect(yield* Fiber.join(settled)).toMatchObject({ outcome: "complete" });
        const { parts } = yield* session.handle.snapshot();
        expect(text(parts).at(-1)).toBe("assistant: Answers: EU West, Smoke tests, a dry run");
        return yield* session.rows;
      }),
    );
    expect(rows).toEqual([
      expect.objectContaining({
        command: "interview.open",
        state: "success",
        interview: expect.objectContaining({ sessionId }),
        interviewResult: expect.objectContaining({ cancelled: false }),
      }),
    ]);
    expect(stable(yield* cake(Effect.flatMap(openSession, (session) => session.rows)))).toEqual(
      stable(rows),
    );
  }),
);

it.live("tells Claude that a question was skipped, and closes one that is stopped", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const skipped = yield* session.send("Ask me where to deploy");
        yield* session.respond(yield* session.nextQuestion, { cancelled: true });
        expect(yield* Fiber.join(skipped)).toMatchObject({ outcome: "complete" });
        expect(text((yield* session.handle.snapshot()).parts).at(-1)).toBe(
          "assistant: You skipped the questions.",
        );
        const stopped = yield* session.send("Ask me where to deploy");
        yield* session.nextQuestion;
        yield* session.handle.abort({ by: "user" });
        expect(yield* Fiber.join(stopped)).toMatchObject({ outcome: "aborted" });
        expect(yield* session.coordinator.pendingUserInputs()).toEqual([]);
        expect((yield* session.rows).map((row) => row.state)).toEqual(["success", "interrupted"]);
        expect(yield* session.ask("Go on")).toMatchObject({ answer: "Echo: Go on" });
      }),
    );
  }),
);

it.live.each([{ anonymousCalls: false }, { anonymousCalls: true }])(
  "shows HTML and a widget that Claude wrote, with calls named: $anonymousCalls",
  (state) =>
    Effect.gen(function* () {
      const { fake, cake } = yield* setup(state);
      const rows = yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          expect(yield* session.ask("Show the test results")).toMatchObject({
            outcome: "complete",
            answer: "Two tests failed.",
          });
          expect(yield* session.ask("Build a counter")).toMatchObject({
            outcome: "complete",
            answer: "The counter is ready.",
          });
          return yield* session.rows;
        }),
      );
      expect(rows.map(({ command, artifactId }) => ({ command, artifactId }))).toEqual([
        { command: "html.present", artifactId: "test-results" },
        { command: "widgets.present", artifactId: undefined },
        { command: "widgets.present", artifactId: "tap-counter" },
      ]);
      // Claude looked at the screenshot before it published the widget.
      expect(rows[1]?.outputContent).toContainEqual({
        type: "image",
        mimeType: "image/png",
        data: pixel,
      });
      expect(stable(yield* cake(Effect.flatMap(openSession, (session) => session.rows)))).toEqual(
        stable(rows),
      );
      const [cakeTool] = fake.log().find(({ event }) => event === "tools")?.tools ?? [];
      expect(cakeTool).toMatchObject({
        name: "cake",
        _meta: { "anthropic/alwaysLoad": true },
      });
      const { sdkMcpServerConfigs } = controls(fake, "initialize").find(
        (request) => request.sdkMcpServers,
      );
      expect(sdkMcpServerConfigs.cake.timeout).toBeGreaterThan(24 * 60 * 60 * 1000);
      for (const run of [
        sidecar.runInlineWidgetGeneration,
        sidecar.runInlineWidgetRepair,
        sidecar.runInlineWidgetVisualReview,
      ])
        expect(run).not.toHaveBeenCalled();
    }),
);

it.live("steers a running turn, and settles both messages with one answer", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const settled = yield* session.send("Keep working");
        yield* runningTool(session);
        yield* session.handle.steer("Use the other file");
        expect(yield* Fiber.join(settled)).toMatchObject({ outcome: "complete" });
        const { parts, streaming } = yield* observedSnapshot(
          session.handle,
          (snapshot) => !snapshot.streaming,
        );
        expect(streaming).toBe(false);
        expect(text(parts)).toEqual([
          "user: Keep working",
          "assistant: Working on it.",
          "user: Use the other file",
          "assistant: Changed course: Use the other file",
        ]);
        const answer = parts.at(-1);
        expect(answer?.kind === "text" && answer.responseToTurnIds).toHaveLength(2);
        expect(fake.log().at(-1)).toBeDefined();
      }),
    );
    // The same order and grouping when read back.
    yield* cake(
      Effect.gen(function* () {
        const { parts } = yield* (yield* openSession).handle.snapshot();
        expect(text(parts)).toEqual([
          "user: Keep working",
          "assistant: Working on it.",
          "user: Use the other file",
          "assistant: Changed course: Use the other file",
        ]);
        const answer = parts.at(-1);
        expect(answer?.kind === "text" && answer.responseToTurnIds).toHaveLength(2);
      }),
    );
  }),
);

it.live("tells the answers of queued follow-ups apart, also when read back", () =>
  Effect.gen(function* () {
    const { cake } = yield* setup();
    const inputIds: string[] = [];
    const before = (parts: ConversationSnapshot["parts"]) =>
      answersBeforeLast(parts, { inputIds, status: "complete", pi: false }).map(({ text }) => text);
    const answers = yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const settled = yield* session.send("Keep working");
        yield* runningTool(session);
        yield* session.handle.steer("Use the other file");
        yield* session.handle.followUp("And the callers?");
        yield* Fiber.join(settled);
        const { parts } = yield* observedSnapshot(
          session.handle,
          (snapshot) =>
            !snapshot.streaming &&
            text(snapshot.parts).at(-1)?.startsWith("assistant") === true &&
            text(snapshot.parts).includes("user: And the callers?"),
        );
        for (const part of parts)
          if (part.kind === "text" && part.turnId) inputIds.push(part.turnId);
        expect(inputIds).toHaveLength(3);
        return before(parts);
      }),
    );
    expect(answers).toEqual(["Changed course: Use the other file"]);
    yield* cake(
      Effect.gen(function* () {
        const { parts } = yield* (yield* openSession).handle.snapshot();
        expect(before(parts)).toEqual(answers);
      }),
    );
  }),
);

it.live("tells which turn the plan's limit ended, and not one that failed for another reason", () =>
  Effect.gen(function* () {
    const { cake, fake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const limits = yield* PlanLimits;
        const refused = () => limits.outage("cake.claude")?.refusedTurnIds;
        const session = yield* openSession;
        const settled = yield* session.send("Keep working");
        yield* runningTool(session);
        const resetsAt = Math.floor(Date.now() / 1_000) + 3_600;
        fake.set({ planLimit: { resetsAt } });
        const next = yield* session.handle.followUp("And the callers?");
        yield* session.handle.steer("Use the other file");
        // It was running when the limit was reached, and got its reply.
        expect((yield* Fiber.join(settled)).outcome).toBe("complete");
        yield* until(Effect.sync(refused), (ids) => ids !== undefined);
        expect(refused()).toEqual([next]);
        yield* until(session.handle.currentTurnIds(), (ids) => ids.length === 0);
        fake.set({ planLimit: { silent: true } });
        const again = yield* session.handle.prompt("Once more");
        yield* until(Effect.sync(refused), (ids) => ids?.length === 2);
        expect(refused()).toEqual([next, again]);
        yield* until(session.handle.currentTurnIds(), (ids) => ids.length === 0);
        fake.set({});
        const before = limits.sessionRefusal(sessionId);
        expect(before).toMatchObject({ planId: "cake.claude" });
        expect((yield* session.ask("Lose the sign-in")).outcome).toBe("failed");
        expect(refused()).toEqual([next, again]);
        expect(limits.sessionRefusal(sessionId)).toEqual(before);
      }),
    );
  }),
);

it.live("has no turn while a message only waits after the plan's limit, also after a restart", () =>
  Effect.gen(function* () {
    const { root, cake, fake } = yield* setup();
    const work = workIn(root);
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* session.send("Keep working");
        yield* runningTool(session);
        fake.set({ planLimit: {} });
        yield* session.handle.followUp("Refused");
        yield* session.handle.followUp("Waiting");
        expect(yield* work).toBe("turn");
        yield* session.handle.steer("Use the other file");
        yield* until(work, (now) => now === "held");
        expect(yield* queued(session)).toEqual(["Waiting"]);
      }),
    );
    fake.set({});
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* session.replay;
        yield* until(work, (now) => now === "held");
        expect(yield* queued(session)).toEqual(["Waiting"]);
        yield* session.handle.setQueuePaused(false);
        yield* until(work, (now) => now === undefined);
        expect(text((yield* session.handle.snapshot()).parts)).toContain(
          "assistant: Echo: Waiting",
        );
      }),
    );
  }),
);

it.live("holds queued messages so they can be edited, moved, removed and sent now", () =>
  Effect.gen(function* () {
    const { cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const { handle } = session;
        const first = yield* session.send("Keep working");
        yield* runningTool(session);
        const ids: string[] = [];
        for (const message of ["One", "Two", "Three", "Four"])
          ids.push(yield* handle.followUp(message));
        const [one, two, three, four] = ids;
        yield* handle.updateQueuedMessage(two!, "Two, edited");
        yield* handle.removeQueuedMessage(three!);
        yield* handle.reorderPendingMessage({ itemId: four!, position: 1 });
        expect((yield* handle.pendingMessages()).items.map(({ text }) => text)).toEqual([
          "Four",
          "One",
          "Two, edited",
        ]);
        // Nothing waits inside Claude Code, which would merge the messages.
        yield* handle.sendQueuedMessageNow(one!);
        expect(yield* Fiber.join(first)).toMatchObject({ outcome: "aborted" });
        const { parts } = yield* observedSnapshot(
          handle,
          (snapshot) => !snapshot.streaming && text(snapshot.parts).length >= 8,
        );
        expect(text(parts)).toEqual([
          "user: Keep working",
          "assistant: Working on it.",
          "user: One",
          "assistant: Echo: One",
          "user: Four",
          "assistant: Echo: Four",
          "user: Two, edited",
          "assistant: Echo: Two, edited",
        ]);
      }),
    );
  }),
);

it.live("stops a turn, holds the queue, and goes on when asked", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const { handle } = session;
        const settled = yield* session.send("Keep working");
        yield* runningTool(session);
        yield* handle.followUp("Later");
        yield* handle.abort({ by: "user" });
        expect(yield* Fiber.join(settled)).toMatchObject({ outcome: "aborted", stopped: true });
        expect((yield* session.rows).map((row) => row.state)).toEqual(["interrupted"]);
        expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
        yield* handle.setQueuePaused(false);
        const { parts } = yield* observedSnapshot(handle, (snapshot) =>
          text(snapshot.parts).includes("assistant: Echo: Later"),
        );
        expect(parts.some((part) => part.kind === "notice")).toBe(false);
        // One program served the whole session.
        expect(
          fake.log().filter(({ args }) => args?.includes(`--session-id=${sessionId}`)),
        ).toHaveLength(1);
      }),
    );
  }),
);

it.live("does not send a message that was stopped while Claude Code was still starting", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup({ startsAfter: 300 });
    yield* cake(
      Effect.gen(function* () {
        const { handle, ask } = yield* openSession;
        const sending = yield* Effect.forkScoped(Effect.flip(handle.prompt("Too late")));
        yield* until(
          Effect.sync(() => fake.log()),
          (log) => log.some(({ args }) => args?.includes(`--session-id=${sessionId}`)),
        );
        yield* handle.abort({ by: "user" });
        expect(String(yield* Fiber.join(sending))).toContain("Stopped before Claude started");
        expect((yield* handle.snapshot()).streaming).toBe(false);
        expect(sent(fake)).toEqual([]);
        expect(yield* ask("Hello")).toMatchObject({ answer: "Echo: Hello" });
      }),
    );
  }),
);

it.live("stops a message on its way to a running Claude Code", () =>
  Effect.gen(function* () {
    const { root, fake, env } = yield* setup();
    yield* Effect.promise(async () => {
      const settled: string[] = [];
      let reading = Promise.resolve();
      const session = await claude(env).open({
        sessionId,
        integrationId: "cake.claude",
        nativeRef: sessionId,
        workingDirectory: root,
        host: {
          resources: async () => {
            await reading;
            return { instructions: "" };
          },
        },
        emit: (event) => {
          if (event.type === "settled") settled.push(`${event.turnId} ${event.outcome}`);
        },
      });
      const submit = (turnId: string, delivery: IntegrationInput["delivery"] = "prompt") =>
        session.submit({ turnId, text: turnId, delivery });
      try {
        await submit("Hello");
        await vi.waitFor(() => expect(settled).toEqual(["Hello complete"]));

        let read = Promise.withResolvers<void>();
        reading = read.promise;
        const late = submit("Too late");
        await session.stop();
        read.resolve();
        await expect(late).rejects.toThrow("Stopped");
        expect(await session.receipt?.("Too late")).toBeUndefined();

        // The same for a message that leaves the queue by itself.
        await submit("Keep working");
        await vi.waitFor(async () =>
          expect((await session.snapshot()).parts?.at(-1)).toMatchObject({ state: "running" }),
        );
        await submit("Queued", "follow-up");
        read = Promise.withResolvers<void>();
        reading = read.promise;
        const next = session.queue!.sendNow!("Queued");
        await vi.waitFor(() => expect(settled).toContain("Keep working aborted"));
        await session.stop();
        read.resolve();
        await next;
        await vi.waitFor(async () => expect((await session.snapshot()).queuePaused).toBe(true));
        expect((await session.queue!.list()).map(({ text }) => text)).toEqual(["Queued"]);
        expect(sent(fake).map((content) => content.at(-1).text)).toEqual(["Hello", "Keep working"]);
      } finally {
        await session.close();
      }
    });
  }),
);

it.live("changes model and effort during a session and starts the next one with them", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const { handle, ask } = yield* openSession;
        yield* ask("Hello");
        yield* handle.applyConfiguration({ ...configuration, options: { effort: "high" } });
        expect(controls(fake, "apply_flag_settings").at(-1)?.settings).toEqual({
          effortLevel: "high",
        });
        yield* handle.applyConfiguration({ ...configuration, modelId: "haiku" });
        expect(controls(fake, "set_model").at(-1)?.model).toBe("haiku");
        expect(controls(fake, "apply_flag_settings").at(-1)?.settings).toEqual({
          effortLevel: null,
        });
        expect((yield* handle.snapshot()).model).toMatchObject({ id: "haiku", name: "Haiku 4.5" });
        yield* handle.applyConfiguration({ ...configuration, options: { effort: "low" } });
      }),
    );
    yield* cake(Effect.flatMap(openSession, ({ ask }) => ask("Hello")));
    const args: string[] = fake.log().findLast(({ event }) => event === "start")?.args;
    expect(args).toContain("--effort=low");
    expect(args.join(" ")).not.toContain("--model");
  }),
);

it.live("reports the model and effort in use, also before anything is sent", () =>
  Effect.gen(function* () {
    const { root, fake, cake } = yield* setup();
    const inUse = ({ handle }: Session) =>
      Effect.map(handle.snapshot(), ({ model, options, effectiveOptions }) => [
        model?.name,
        options?.effort,
        effectiveOptions,
      ]);
    const settles = (session: Session, expected: unknown[]) =>
      until(inUse(session), (value) => JSON.stringify(value) === JSON.stringify(expected));
    const choose = ({ handle }: Session, modelId: string, effort?: string) =>
      handle.applyConfiguration({
        ...configuration,
        modelId,
        ...(effort ? { options: { effort } } : {}),
      });
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        // Nothing was sent. The check that finds commands tells what the default is.
        yield* settles(session, ["Default (Opus)", undefined, { effort: "medium" }]);
        yield* choose(session, "default", "high");
        yield* settles(session, ["Default (Opus)", "high", { effort: "high" }]);
        expect(sent(fake)).toEqual([]);

        yield* session.ask("Hello");
        yield* settles(session, ["Default (Opus)", "high", { effort: "high" }]);
        yield* choose(session, "opus", "low");
        expect(yield* inUse(session)).toEqual(["Opus", "low", { effort: "low" }]);
        yield* choose(session, "opus");
        expect(yield* inUse(session)).toEqual(["Opus", undefined, { effort: "medium" }]);
        // This model has no effort setting, so there is nothing to show.
        yield* choose(session, "haiku");
        expect(yield* inUse(session)).toEqual(["Haiku 4.5", undefined, {}]);
        // What is in force wins over what was asked for.
        yield* choose(session, "opus", "high");
        yield* kill(fake);
        fake.set({ effortLimit: "low" });
        yield* session.ask("Hello again");
        yield* settles(session, ["Opus", "high", { effort: "low" }]);
      }),
    );
    fake.set({});
    const messages = sent(fake).length;
    yield* cake(
      Effect.gen(function* () {
        yield* settles(yield* openSession, ["Opus", "high", { effort: "high" }]);
      }),
    );
    fake.set({ silentAboutUse: true });
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* choose(session, "opus");
        yield* settles(session, ["Opus", undefined, { effort: null }]);
        // The same request also returns the user's settings, which can hold credentials.
        expect(JSON.stringify(yield* session.handle.snapshot())).not.toContain("header-secret");
      }),
    );
    expect(sent(fake)).toHaveLength(messages);
    const files = yield* Effect.promise(() => readdir(join(root, "data", "sessions")));
    for (const file of files)
      expect(
        yield* Effect.promise(() => readFile(join(root, "data", "sessions", file), "utf8")),
      ).not.toContain("header-secret");
  }),
);

it.live("sends images and Cake's context without changing the message the user sees", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    const submit = (session: Session) =>
      session.handle.submit({
        turnId: "20000000-0000-4000-8000-000000000001",
        delivery: "prompt",
        text: "<note>Hidden</note>\n\nWhat is this?",
        attachments: [{ kind: "image", name: "a.png", mimeType: "image/png", data: pixel }],
        markdown: false,
        internal: {
          _tag: "UserWithReminders",
          text: "<note>Hidden</note>\n\nWhat is this?",
          notices: [],
          userText: "What is this?",
        },
      });
    const live = yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* submit(session);
        return yield* observedSnapshot(
          session.handle,
          (snapshot) => !snapshot.streaming && text(snapshot.parts).length === 2,
        );
      }),
    );
    expect(text(live.parts)).toEqual(["user: What is this?", "assistant: Saw 1 image"]);
    expect(live.parts[1]).toMatchObject({
      kind: "attachment",
      attachmentKind: "image",
      data: pixel,
    });
    expect(sent(fake)[0]).toEqual([
      { type: "text", text: "<cake_context>\n<note>Hidden</note>\n</cake_context>" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: pixel } },
      { type: "text", text: "What is this?" },
    ]);
    const reopened = yield* cake(Effect.flatMap(openSession, ({ handle }) => handle.snapshot()));
    expect(stable(reopened.parts)).toEqual(stable(live.parts));
  }),
);

it.live("tells Claude about voice mode once, outside the message that the user sees", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    const parts = yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const say = (id: string, words: string, count: number) =>
          session.handle
            .submit({
              turnId: `20000000-0000-4000-8000-00000000000${id}`,
              delivery: "prompt",
              text: words,
              attachments: [],
              markdown: false,
              responseMode: "voice",
            })
            .pipe(
              Effect.andThen(
                observedSnapshot(
                  session.handle,
                  (snapshot) => !snapshot.streaming && text(snapshot.parts).length === count,
                ),
              ),
            );
        yield* say("1", "Hello", 2);
        return (yield* say("2", "And now?", 4)).parts;
      }),
    );
    expect(text(parts).filter((line) => line.startsWith("user:"))).toEqual([
      "user: Hello",
      "user: And now?",
    ]);
    const messages = sent(fake).map((content) => JSON.stringify(content));
    expect(messages[0]).toContain("Cake response mode: voice.");
    expect(messages[1]).toContain("And now?");
    expect(messages[1]).not.toContain("Cake response mode");
    const reopened = yield* cake(Effect.flatMap(openSession, ({ handle }) => handle.snapshot()));
    expect(JSON.stringify(reopened.parts)).not.toContain("Cake response mode");
  }),
);

it.live(
  "tells Claude again that voice mode is on after each kind of compaction, and only then",
  () =>
    Effect.gen(function* () {
      const { fake, cake } = yield* setup();
      let count = 0;
      const say = Effect.fnUntraced(function* (
        session: Session,
        words: string,
        responseMode?: "voice" | "text",
      ) {
        const before = sent(fake).length;
        yield* session.handle.submit({
          ...input(++count, words),
          ...(responseMode ? { responseMode } : null),
        });
        yield* observedSnapshot(
          session.handle,
          ({ streaming }) => !streaming && sent(fake).length > before,
        );
        return /Cake response mode: (voice|text)\./.exec(JSON.stringify(sent(fake).at(-1)))?.[1];
      });
      const parts = yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          expect(yield* say(session, "Hello", "voice")).toBe("voice");
          yield* say(session, "/compact", "voice");
          expect(yield* say(session, "After the command", "voice")).toBe("voice");
          expect(yield* say(session, "Work in 5 steps of 50000 tokens", "voice")).toBeUndefined();
          expect(yield* say(session, "After Claude did it", "voice")).toBe("voice");
          expect(yield* say(session, "Once is enough", "voice")).toBeUndefined();
          yield* say(session, "/compact", "text");
          return (yield* session.handle.snapshot()).parts;
        }),
      );
      expect(fake.log().filter(({ event }) => event === "compacted")).toHaveLength(3);
      expect(JSON.stringify(parts)).not.toContain("Cake response mode");
      // Voice mode ended with the restart.
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          expect(yield* say(session, "Typed", "text")).toBe("text");
          expect(yield* say(session, "Typed again", "text")).toBeUndefined();
        }),
      );
    }),
);

it.live("lets Claude compact a long reply of an ordinary session by itself", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    const parts = yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* session.ask("Work in 5 steps of 50000 tokens");
        return (yield* session.handle.snapshot()).parts;
      }),
    );
    const events = (name: string) => fake.log().filter(({ event }) => event === name);
    expect(events("step").map(({ step }) => step)).toEqual([1, 2, 3, 4, 5]);
    expect(events("compacted")).toMatchObject([{ trigger: "auto" }]);
    expect(parts.at(-1)).toMatchObject({ text: "All steps are done." });
    expect(controls(fake, "apply_flag_settings")).not.toHaveLength(0);
    expect(JSON.stringify(controls(fake, "apply_flag_settings"))).not.toContain("autoCompact");
  }),
);

it.live("suggests Claude's commands, runs them, and keeps history from before a compaction", () =>
  Effect.gen(function* () {
    const { cake } = yield* setup();
    const live = yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const { commands } = yield* observedSnapshot(session.handle, (snapshot) =>
          snapshot.commands.some(({ source }) => source === "skill"),
        );
        // Clearing would leave Cake attached to a conversation that no longer continues. Skills
        // that Cake hides from Claude would not run, and /agents has nothing to manage.
        expect(commands.map(({ name, source }) => [name, source])).toEqual([
          ["name", "builtin"],
          ["sidechat", "builtin"],
          // Cake's own, now that Claude Code's skill of that name is gone.
          ["schedule", "builtin"],
          ["toolprune", "builtin"],
          ["compact", "extension"],
          // Claude's own wins over Cake's.
          ["model", "extension"],
          ["usage", "extension"],
          ["review", "skill"],
        ]);
        expect(String(yield* Effect.flip(session.handle.prompt("/clear")))).toContain(
          "Start another session in Cake instead",
        );
        yield* session.ask("Before");
        yield* session.ask("/compact");
        yield* session.ask("After");
        return (yield* session.handle.snapshot()).parts;
      }),
    );
    expect(live.map((part) => (part.kind === "text" ? part.text : part.kind))).toEqual([
      "Before",
      "Echo: Before",
      "/compact",
      "compaction",
      "After",
      "Echo: After",
    ]);
    expect(live[3]).toMatchObject({ tokensBefore: 1200 });
    const reopened = yield* cake(Effect.flatMap(openSession, ({ handle }) => handle.snapshot()));
    expect(stable(reopened.parts)).toEqual(stable(live));
  }),
);

const cacheOf = (session: Session) =>
  Effect.map(session.handle.snapshot(), ({ usage }) => usage?.cache);

it.live.each([
  { cacheLasts: "1h", lifetimeMs: 60 * 60_000 },
  { cacheLasts: "5m", lifetimeMs: 5 * 60_000 },
] as const)(
  "tells when the prompt cache ends, as Anthropic reported it: $cacheLasts",
  ({ cacheLasts, lifetimeMs }) =>
    Effect.gen(function* () {
      const { root, cake } = yield* setup({ cacheLasts });
      const live = yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          const before = Date.now();
          yield* session.ask("Hello");
          const first = yield* cacheOf(session);
          expect(first?.lifetimeMs).toBe(lifetimeMs);
          expect(first?.expiresAt).toBeGreaterThanOrEqual(before + lifetimeMs);
          // test-time: process — The CLI stamps its cache expiry between the two host clock readings.
          expect(first?.expiresAt).toBeLessThanOrEqual(Date.now() + lifetimeMs);

          // A request that writes nothing does not say how long the cache lasts, but renews it.
          yield* session.ask("Only read the cache");
          const renewed = yield* cacheOf(session);
          expect(renewed?.lifetimeMs).toBe(lifetimeMs);
          expect(renewed?.expiresAt).toBeGreaterThan(first!.expiresAt);

          yield* session.ask("And again");
          yield* observedSnapshot(session.handle, ({ usage }) => Boolean(usage?.context));
          return yield* cacheOf(session);
        }),
      );
      yield* cake(
        Effect.gen(function* () {
          const target = { sessionId, ...directories(root) };
          const cold = yield* (yield* CakeSessionRuntimes).inspect(target);
          expect(cold.usage?.cache).toEqual(live);
          const at = live!.expiresAt - lifetimeMs;
          expect(sessionContextCost(cold.contextMetadata, at)).toEqual({
            estimatedTokens: cold.usage?.context?.tokens,
            lastModelActivityAt: new Date(at).toISOString(),
            cache: "warm",
            estimatedExpiresAt: new Date(live!.expiresAt).toISOString(),
          });
        }),
      );
    }),
);

it.live("forgets the prompt cache when the next message cannot use it", () =>
  Effect.gen(function* () {
    const { cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* session.ask("Hello");
        expect(yield* cacheOf(session)).toBeDefined();
        yield* session.ask("/compact");
        expect(yield* cacheOf(session)).toBeUndefined();
        yield* session.ask("Hello again");
        expect(yield* cacheOf(session)).toBeDefined();
        yield* session.handle.applyConfiguration({ ...configuration, modelId: "haiku" });
        expect(yield* cacheOf(session)).toBeUndefined();
      }),
    );
  }),
);

it.live("does not guess how long the prompt cache lasts", () =>
  Effect.gen(function* () {
    const { cake } = yield* setup({ cacheLasts: "unsaid" });
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* session.ask("Hello");
        const { usage } = yield* session.handle.snapshot();
        expect(usage).toBeDefined();
        expect(usage?.cache).toBeUndefined();
      }),
    );
  }),
);

it.live("shows a subagent's calls inside the call that started it", () =>
  Effect.gen(function* () {
    const { cake } = yield* setup();
    const nested = expect.objectContaining({
      name: "Agent",
      state: "success",
      nestedCalls: {
        calls: [
          expect.objectContaining({
            name: "bash",
            input: "ls",
            state: "success",
            output: "greeting.txt",
          }),
        ],
      },
    });
    const live = yield* cake(Effect.flatMap(openSession, ({ ask }) => ask("Send a subagent")));
    expect(live.rows).toEqual([nested]);
    expect(yield* cake(Effect.flatMap(openSession, ({ rows }) => rows))).toEqual([nested]);
  }),
);

/** Whether the session works, as the project's working dot reads it after each change. */
const followWork = Effect.gen(function* () {
  const sessions = yield* CakeSessionRuntimes;
  const updates = yield* Queue.unbounded<boolean>();
  yield* sessions.liveSessionChanges().pipe(
    Stream.mapEffect(() => sessions.liveSessions()),
    Stream.map((live) => live.find((session) => session.sessionId === sessionId)?.working === true),
    Stream.changes,
    Stream.runForEach((working) => Queue.offer(updates, working)),
    Effect.forkScoped,
  );
  return Queue.take(updates).pipe(Effect.timeout("4 seconds"));
});

it.live("counts as working for a turn, and not while the report of that turn is delivered", () =>
  Effect.gen(function* () {
    const { cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const delivered = yield* Deferred.make<void>();
        const session = yield* openIntegrationSession({
          configuration,
          onTurnSettled: () => Deferred.await(delivered),
        });
        const working = yield* followWork;
        expect(yield* working).toBe(false);
        yield* session.handle.prompt("Hello");
        expect(yield* working).toBe(true);
        expect(yield* working).toBe(false);
        yield* Deferred.succeed(delivered, undefined);
        // A stopped turn, and the message that waits behind it, are not work either.
        yield* until(session.handle.currentTurnIds(), (turns) => turns.length === 0);
        yield* session.handle.prompt("Keep working");
        expect(yield* working).toBe(true);
        yield* runningTool(session);
        yield* session.handle.followUp("Later");
        yield* until(queued(session), (waiting) => waiting.length === 1);
        yield* session.handle.abort();
        expect(yield* working).toBe(false);
        expect(yield* queued(session)).toEqual(["Later"]);
      }),
    );
  }),
);

it.live("counts as working while Claude's background agent goes on, but not for a server", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const working = yield* followWork;
        expect(yield* working).toBe(false);
        expect(yield* session.ask("Start a background agent")).toMatchObject({
          answer: "Started.",
        });
        expect(yield* session.handle.snapshot()).toMatchObject({ streaming: false });
        expect(yield* working).toBe(true);
        const live = yield* (yield* CakeSessionRuntimes).liveSessions();
        expect(live).toMatchObject([{ sessionId, working: true }]);
        yield* session.ask("End the background agent");
        expect(yield* working).toBe(false);
        // Claude Code cannot say that its agents ended when it is gone itself.
        yield* session.ask("Start a background agent");
        expect(yield* working).toBe(true);
        yield* kill(fake);
        expect(yield* working).toBe(false);
      }),
    );
  }),
);

it.live("reports a command left in the background, which is not work of the session", () =>
  Effect.gen(function* () {
    const { cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const sessions = yield* CakeSessionRuntimes;
        const updates = yield* Queue.unbounded<string>();
        yield* sessions.liveSessionChanges().pipe(
          Stream.mapEffect(() => sessions.liveSessions()),
          Stream.map(([live]) =>
            live?.working ? "working" : live?.backgroundCommand ? "command" : "idle",
          ),
          Stream.changes,
          Stream.runForEach((state) => Queue.offer(updates, state)),
          Effect.forkScoped,
        );
        const becomes = Effect.fn("Test.becomes")(function* (state: string) {
          while ((yield* Queue.take(updates).pipe(Effect.timeout("4 seconds"))) !== state);
        });
        yield* becomes("idle");
        yield* session.ask("Leave a command");
        yield* becomes("working");
        yield* becomes("command");
        yield* session.ask("End the background command");
        yield* becomes("working");
        yield* becomes("idle");
      }),
    );
  }),
);

it.live("counts the steps of Claude's background agent as signs of life", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* session.ask("Leave an agent that takes a step");
        const lastEventAt = Effect.map(
          (yield* CakeSessionRuntimes).liveSessions(),
          ([live]) => live!.lastEventAt,
        );
        const before = yield* lastEventAt;
        // test-time: measurement — Check that the idle CLI reports no progress across distinct clock ticks.
        yield* Effect.sleep("100 millis");
        expect(yield* lastEventAt).toBe(before);
        fake.signal("step", "now");
        yield* until(lastEventAt, (at) => at > before);
      }),
    );
  }),
);

it.live.each([
  { task: "agent", asked: "Leave an agent", working: true, ending: "completed" },
  { task: "agent", asked: "Leave an agent", working: true, ending: "stopped" },
  { task: "agent", asked: "Leave an agent", working: true, ending: "exited" },
  { task: "tests", asked: "Leave the tests running", working: false, ending: "completed" },
  { task: "tests", asked: "Leave the tests running", working: false, ending: "stopped" },
  { task: "tests", asked: "Leave the tests running", working: false, ending: "exited" },
])(
  "stays open without a window until what Claude left in the background has ended: $task $ending",
  ({ task, asked, working, ending }) =>
    Effect.gen(function* () {
      const { fake, cake } = yield* setup();
      yield* cake(
        Effect.gen(function* () {
          const sessions = yield* CakeSessionRuntimes;
          const open = Effect.map(sessions.liveSessions(), (live) =>
            live.map(({ working }) => working),
          );
          yield* Effect.scoped(
            Effect.gen(function* () {
              expect(yield* (yield* openSession).ask(asked)).toMatchObject({ outcome: "complete" });
              // The turn is over, so nothing but the task keeps the session.
              yield* until(sessions.activeWorkingDirectories(), (paths) => paths.length === 0);
            }),
          );
          expect(yield* open).toEqual([working]);
          if (ending === "exited") yield* kill(fake);
          else fake.signal(task, ending);
          if (ending === "completed") {
            // Longer than Cake waits for the turn in which Claude reads the report.
            // test-time: process — Keep the external Claude report unanswered through its real grace period.
            yield* Effect.sleep("2500 millis");
            expect(yield* open).toEqual([true]);
            fake.signal(`${task}-answer`, "now");
          }
          yield* until(open, (live) => live.length === 0);
          yield* Effect.promise(() => fake.ended());
          if (ending !== "completed") return;
          const { parts } = yield* (yield* openSession).handle.snapshot();
          expect(text(parts).at(-1)).toBe(`assistant: Read the report of the ${task}.`);
        }),
      );
    }),
);

const lostTitle = "Background command lost";
/** Opens the session as its owner would, who is told what was lost. */
const openTold = Effect.gen(function* () {
  const told: string[] = [];
  const session = yield* openIntegrationSession({
    configuration,
    onBackgroundLost: (message) => Effect.sync(() => void told.push(message)),
  });
  const titles = Effect.map(session.handle.snapshot(), ({ parts }) =>
    notices(parts).map(({ title }) => title),
  );
  const root = join((yield* ProjectSessionConfiguration).agentDirectory, "..");
  const outcome = Effect.map(
    (yield* CakeSessionRuntimes).currentStatus({ sessionId, ...directories(root) }),
    (status) => status?.latestTurnOutcome,
  );
  return { ...session, told, titles, outcome };
});

it.live.each(["Claude crashed", "Cake quit"])(
  "says that a background command was lost, until the next message: %s",
  (cause) =>
    Effect.gen(function* () {
      const { root, fake, cake } = yield* setup();
      yield* cake(
        Effect.gen(function* () {
          const { ask, told, titles, outcome } = yield* openTold;
          expect(yield* ask("Leave the tests running")).toMatchObject({ outcome: "complete" });
          const journal = (yield* RuntimeRecoveryStorage).get(sessionId);
          yield* until(journal, (record) => record?.background === "running");
          expect([told.length, yield* titles, yield* outcome]).toEqual([0, [], "complete"]);
          if (cause === "Cake quit") return;
          yield* kill(fake);
          yield* until(titles, (shown) => shown.includes(lostTitle));
          expect([told.length, yield* outcome]).toEqual([1, "failed"]);
        }),
      );
      // The next Cake notices it by itself, once.
      yield* cake(
        Effect.gen(function* () {
          const { told, titles, outcome } = yield* openTold;
          expect(told).toHaveLength(cause === "Cake quit" ? 1 : 0);
          expect([yield* titles, yield* outcome]).toEqual([[lostTitle], "failed"]);
        }),
      );
      yield* cake(
        Effect.gen(function* () {
          const closed = (yield* CakeSessionRuntimes).currentStatus({
            sessionId,
            ...directories(root),
          });
          expect(yield* closed).toMatchObject({ latestTurnOutcome: "failed" });
          const { ask, told, titles, outcome } = yield* openTold;
          yield* ask("Hello");
          expect([told.length, yield* titles, yield* outcome]).toEqual([0, [], "complete"]);
        }),
      );
    }),
);

it.live("says nothing about a background command that ended before Cake quit", () =>
  Effect.gen(function* () {
    const { cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const { ask } = yield* openTold;
        yield* ask("Leave a command");
        const journal = (yield* RuntimeRecoveryStorage).get(sessionId);
        yield* until(journal, (record) => record?.background === "running");
        yield* ask("End the background command");
        yield* until(journal, (record) => record?.background === undefined);
      }),
    );
    yield* cake(
      Effect.gen(function* () {
        const { told, titles } = yield* openTold;
        expect([told.length, yield* titles]).toEqual([0, []]);
      }),
    );
  }),
);

it.live("puts a message that a crash lost back in the queue, and sends it when resumed", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle, settled, activity } = session;
        yield* session.ask("Hello");
        // The fake exits before it saves this message, so Claude would never know of it.
        yield* handle.submit(input(1, "Crash"));
        yield* observedSnapshot(handle, (snapshot) => snapshot.streaming);
        yield* handle.followUp("Later");
        const before = activity.count;
        const crashed = yield* observedSnapshot(handle, (snapshot) => !snapshot.streaming);
        expect(crashed.queuePaused).toBe(true);
        expect(yield* queued(session)).toEqual(["Crash", "Later"]);
        expect(text(crashed.parts)).toEqual([
          "user: Hello",
          "assistant: Echo: Hello",
          "assistant: Half a sent",
        ]);
        expect(notices(crashed.parts)).toEqual([
          expect.objectContaining({
            tone: "error",
            title: "Claude Code stopped unexpectedly",
            detail: expect.stringContaining("went back to the queue"),
          }),
        ]);
        yield* settledCount(session, 1);
        expect(settled).toHaveLength(1);
        // No turn settled, but the sidebar must stop saying that Claude is working.
        yield* until(
          Effect.sync(() => activity.count),
          (count) => count > before,
        );

        yield* handle.updateQueuedMessage(turnId(1), "Try again");
        yield* handle.setQueuePaused(false);
        yield* settledCount(session, 3);
        expect(settled.slice(1)).toEqual([
          "1 complete Echo: Try again",
          expect.stringMatching(/complete Echo: Later$/),
        ]);
        expect(
          fake.log().filter(({ args }) => args?.includes(`--resume=${sessionId}`)),
        ).toHaveLength(1);
      }),
    );
  }),
);

it.live("puts only the unsaved messages of a crashed turn back in the queue", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle, settled } = session;
        yield* handle.submit(input(1, "Crash when steered"));
        yield* observedSnapshot(handle, (snapshot) =>
          text(snapshot.parts).includes("assistant: Working on it."),
        );
        yield* handle.submit({ ...input(2, "Use the other file"), delivery: "steer" });
        const crashed = yield* observedSnapshot(handle, (snapshot) => !snapshot.streaming);
        expect(text(crashed.parts)).toEqual([
          "user: Crash when steered",
          "assistant: Working on it.",
        ]);
        expect(crashed.queuePaused).toBe(true);
        expect(yield* queued(session)).toEqual(["Use the other file"]);
        yield* settledCount(session, 1);
        expect(settled).toEqual(["1 failed"]);
        yield* handle.setQueuePaused(false);
        yield* settledCount(session, 2);
        expect(settled[1]).toBe("2 complete Echo: Use the other file");

        // A message that was saved stays where it is.
        yield* handle.submit(input(3, "Keep working"));
        yield* runningTool(session);
        yield* kill(fake);
        const killed = yield* observedSnapshot(handle, (snapshot) => !snapshot.streaming);
        expect(yield* queued(session)).toEqual([]);
        expect(notices(killed.parts).at(-1)).toMatchObject({
          detail: expect.stringContaining("Send a message to continue."),
        });
        yield* settledCount(session, 3);
        expect(settled[2]).toBe("3 failed");
      }),
    );
    const { parts } = yield* cake(Effect.flatMap(openSession, ({ handle }) => handle.snapshot()));
    expect(text(parts).filter((line) => line.startsWith("user"))).toEqual([
      "user: Crash when steered",
      "user: Use the other file",
      "user: Keep working",
    ]);
  }),
);

it.live("keeps queued messages when Claude can't start, and sends them after signing in", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle, settled } = session;
        yield* handle.submit(input(1, "Keep working"));
        yield* runningTool(session);
        yield* handle.submit({ ...input(2, "One"), delivery: "follow-up" });
        yield* handle.submit({ ...input(3, "Two"), delivery: "follow-up" });
        yield* handle.abort({ by: "user" });
        yield* kill(fake);
        fake.set({ signedIn: false });
        // Trying twice says it once.
        for (const _ of [1, 2]) {
          yield* handle.setQueuePaused(false);
          const failed = yield* observedSnapshot(
            handle,
            (snapshot) => snapshot.queuePaused === true,
          );
          expect(yield* queued(session)).toEqual(["One", "Two"]);
          expect(failed.streaming).toBe(false);
          expect(text(failed.parts)).not.toContain("user: One");
          expect(notices(failed.parts)).toEqual([
            expect.objectContaining({
              title: "Claude couldn’t start",
              detail: expect.stringMatching(/signed out.*still in the queue\.$/),
            }),
          ]);
        }
        yield* settledCount(session, 1);
        expect(settled).toEqual(["1 aborted"]);

        fake.set({});
        yield* handle.setQueuePaused(false);
        yield* settledCount(session, 3);
        expect(settled.slice(1)).toEqual(["2 complete Echo: One", "3 complete Echo: Two"]);
        expect(notices((yield* handle.snapshot()).parts)).toEqual([]);
      }),
    );

    // Messages that were never sent also survive a restart into a signed-out Claude.
    fake.set({ signedIn: false });
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle, settled } = session;
        yield* handle.recover([input(4, "Three"), input(5, "Four")]);
        expect(yield* queued(session)).toEqual(["Three", "Four"]);
        expect((yield* handle.snapshot()).queuePaused).toBe(true);
        fake.set({});
        yield* handle.setQueuePaused(false);
        yield* settledCount(session, 2);
        expect(settled).toEqual(["4 complete Echo: Three", "5 complete Echo: Four"]);
      }),
    );
  }),
);

it.live("replays the queue after a restart as the user last edited, ordered and trimmed it", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* handle.submit(input(1, "Keep working"));
        yield* runningTool(session);
        const add = (index: number, text: string) =>
          handle.submit({ ...input(index, text), delivery: "follow-up" });
        // Reminders repeat the words of the message, so they must not bring the old ones back.
        const old = "<note>Hidden</note>\n\nDelete the old files";
        yield* handle.submit({
          ...input(2, old),
          delivery: "follow-up",
          internal: {
            _tag: "UserWithReminders",
            text: old,
            notices: [],
            userText: "Delete the old files",
          },
        });
        yield* add(3, "Second");
        yield* add(4, "Third");
        yield* add(5, "Not needed");
        yield* handle.updateQueuedMessage(turnId(2), "Keep the old files");
        yield* handle.reorderPendingMessage({ itemId: turnId(4), position: 1 });
        yield* handle.removeQueuedMessage(turnId(5));
        expect(yield* queued(session)).toEqual(["Third", "Keep the old files", "Second"]);
      }),
    );
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.replay;
        yield* settledCount(session, 4);
        expect(session.settled.map((line) => line.slice(0, 10))).toEqual([
          "1 complete",
          "4 complete",
          "2 complete",
          "3 complete",
        ]);
        expect(words(fake).slice(2)).toEqual(["Third", "Keep the old files", "Second"]);
        expect(JSON.stringify(sent(fake))).not.toMatch(/Delete the old files|Not needed/);
      }),
    );
  }),
);

it.live("replays an edit that was saved on the second try", () =>
  Effect.gen(function* () {
    const { root, fake, cake } = yield* setup();
    const journal = join(root, "state", "recovery-intents");
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* handle.submit(input(1, "Keep working"));
        yield* runningTool(session);
        yield* handle.submit({ ...input(2, "Delete the old files"), delivery: "follow-up" });
        const edit = handle.updateQueuedMessage(turnId(2), "Keep the old files");
        yield* Effect.promise(() => chmod(journal, 0o500));
        const failure = yield* Effect.flip(edit);
        yield* Effect.promise(() => chmod(journal, 0o700));
        expect(failure.message).toContain("could not save that for a restart");
        // The editor stays open after a failure, and the user saves the same text again.
        yield* edit;
      }),
    );
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.replay;
        yield* settledCount(session, 2);
        expect(words(fake).at(-1)).toBe("Keep the old files");
        expect(JSON.stringify(sent(fake))).not.toContain("Delete the old files");
      }),
    );
  }),
);

it.live("replays messages that a crash returned in the order and with the text last seen", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* handle.submit(input(1, "Crash when steered"));
        yield* observedSnapshot(handle, (snapshot) =>
          text(snapshot.parts).includes("assistant: Working on it."),
        );
        yield* handle.submit({ ...input(2, "Later"), delivery: "follow-up" });
        yield* handle.submit({ ...input(3, "Use the other file"), delivery: "steer" });
        yield* observedSnapshot(handle, (snapshot) => snapshot.queuePaused === true);
        expect(yield* queued(session)).toEqual(["Use the other file", "Later"]);
        yield* settledCount(session, 1);
      }),
    );
    // Another crash, and this time the user changes the message that came back.
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* session.replay;
        // The crash paused the queue, and the restart did not resume it.
        expect(yield* queued(session)).toEqual(["Use the other file", "Later"]);
        yield* handle.setQueuePaused(false);
        yield* settledCount(session, 2);
        expect(words(fake).slice(2)).toEqual(["Use the other file", "Later"]);
        yield* handle.submit(input(4, "Crash"));
        yield* observedSnapshot(handle, (snapshot) => snapshot.queuePaused === true);
        yield* handle.updateQueuedMessage(turnId(4), "Try again");
      }),
    );
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.replay;
        expect(yield* queued(session)).toEqual(["Try again"]);
        yield* session.handle.setQueuePaused(false);
        yield* settledCount(session, 1);
        expect(session.settled).toEqual(["4 complete Echo: Try again"]);
        expect(words(fake).slice(4)).toEqual(["Crash", "Try again"]);
      }),
    );
  }),
);

it.live("tells another session when a crash loses its message, and never sends it later", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle, settled, failures } = session;
        yield* handle.submit(input(1, "Crash when steered"));
        yield* observedSnapshot(handle, (snapshot) =>
          text(snapshot.parts).includes("assistant: Working on it."),
        );
        yield* handle.submit({ ...delegated(2, "Theirs"), delivery: "steer" });
        yield* settledCount(session, 2);
        expect(settled).toEqual(["1 failed", "2 failed"]);
        expect(failures.get(turnId(2))).toBe(
          "Claude never read this message, and Cake won’t send it again. Claude Code stopped unexpectedly.",
        );
        expect(yield* queued(session)).toEqual([]);
        const { parts, queuePaused } = yield* handle.snapshot();
        expect(queuePaused).toBe(false);
        expect(notices(parts).at(-1)).toMatchObject({
          detail: expect.stringContaining("A message from another session wasn’t delivered"),
        });

        // One that was only waiting gets its turn, because nobody else would resume the queue.
        yield* handle.submit(input(3, "Keep working"));
        yield* runningTool(session);
        yield* handle.submit({ ...delegated(4, "Waiting"), delivery: "follow-up" });
        yield* kill(fake);
        yield* settledCount(session, 4);
        expect(settled.slice(2)).toEqual([
          "3 failed",
          expect.stringMatching(/^4 complete Echo: [\s\S]*Waiting$/),
        ]);
      }),
    );
    yield* cake(
      Effect.gen(function* () {
        const { handle, replay } = yield* openWatched;
        yield* replay;
        expect((yield* handle.snapshot()).streaming).toBe(false);
      }),
    );
    expect(words(fake).filter((line) => line === "Theirs")).toHaveLength(1);
  }),
);

it.live.each([{ interrupted: true }, { interrupted: false }])(
  "tells another session when Claude can't start after a restart: %o",
  ({ interrupted }) =>
    Effect.gen(function* () {
      const { fake, cake } = yield* setup();
      const inputs = [
        input(2, "Mine"),
        delegated(3, "Theirs"),
        ...(interrupted ? [] : [input(4, "Mine too")]),
      ];
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          if (!interrupted) {
            yield* session.handle.submit(input(1, "Hello"));
            return yield* settledCount(session, 1);
          }
          yield* session.handle.submit(input(1, "Keep working"));
          yield* runningTool(session);
          for (const item of inputs)
            yield* session.handle.submit({ ...item, delivery: "follow-up" });
        }),
      );
      yield* Effect.promise(() => fake.ended());
      fake.set({ signedIn: false });
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          const { handle, settled, failures } = session;
          yield* interrupted ? session.replay : handle.recover(inputs);
          yield* settledCount(session, interrupted ? 2 : 1);
          expect(settled.toSorted()).toEqual([...(interrupted ? ["1 failed"] : []), "3 failed"]);
          expect(failures.get(turnId(3))).toMatch(
            /^Claude never read this message, and Cake won’t send it again\. Claude Code is signed out/,
          );
          expect(yield* queued(session)).toEqual(interrupted ? ["Mine"] : ["Mine", "Mine too"]);
          const { parts, queuePaused } = yield* handle.snapshot();
          expect(queuePaused).toBe(true);
          expect(notices(parts)).toEqual([
            expect.objectContaining({
              title: "Claude couldn’t start",
              detail: expect.stringMatching(/another session wasn’t delivered.*still in the queue/),
            }),
          ]);
          fake.set({});
          yield* handle.setQueuePaused(false);
          yield* settledCount(session, 3);
          expect(words(fake)).not.toContain("Theirs");
        }),
      );
    }),
);

it.live("does not claim to know what Claude saved when it can't read the file after a crash", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle, settled } = session;
        yield* handle.submit(input(1, "Keep working"));
        yield* runningTool(session);
        const file = yield* transcriptOf(fake);
        yield* Effect.promise(() => chmod(file, 0o000));
        yield* kill(fake);
        const crashed = yield* observedSnapshot(handle, (snapshot) => !snapshot.streaming);
        yield* Effect.promise(() => chmod(file, 0o600));
        // Claude had started on it. Resuming a queue must not start it again.
        expect(yield* queued(session)).toEqual([]);
        yield* settledCount(session, 1);
        expect(settled).toEqual(["1 failed"]);
        expect(text(crashed.parts)).toContain("user: Keep working");
        expect(notices(crashed.parts)).toEqual([
          expect.objectContaining({
            title: "Claude Code stopped unexpectedly",
            detail: expect.stringContaining("can’t tell whether Claude started"),
          }),
        ]);
      }),
    );
  }),
);

it.live("sends changed instructions again when the message that carried them was lost", () =>
  Effect.gen(function* () {
    const { root, fake, cake } = yield* setup();
    const describeBoard = (description: string) =>
      Effect.promise(async () => {
        const directory = join(root, ".agents/skills/board");
        await mkdir(directory, { recursive: true });
        await writeFile(
          join(directory, "SKILL.md"),
          `---\nname: board\ndescription: ${description}\n---\n`,
        );
      });
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle, ask } = session;
        yield* ask("Hello");
        yield* describeBoard("Draw a board");
        yield* handle.submit(input(1, "Crash"));
        yield* observedSnapshot(handle, (snapshot) => snapshot.queuePaused === true);
        yield* handle.updateQueuedMessage(turnId(1), "Try again");
        yield* handle.setQueuePaused(false);
        yield* settledCount(session, 2);
        yield* ask("Another");
        // The same when Cake restarts before the user resumes.
        yield* describeBoard("Paint a board");
        yield* handle.submit(input(2, "Crash"));
        yield* observedSnapshot(handle, (snapshot) => snapshot.queuePaused === true);
        yield* handle.updateQueuedMessage(turnId(2), "Try once more");
      }),
    );
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.replay;
        yield* session.handle.setQueuePaused(false);
        yield* settledCount(session, 1);
      }),
    );
    expect(
      sent(fake).map((content) => [
        content.at(-1).text,
        /(Draw|Paint) a board/.exec(JSON.stringify(content))?.[1],
      ]),
    ).toEqual([
      ["Hello", undefined],
      ["Crash", "Draw"],
      ["Try again", "Draw"],
      ["Another", undefined],
      ["Crash", "Paint"],
      ["Try once more", "Paint"],
    ]);
  }),
);

it.live("queues a steering message that arrives after a crash, behind the returned one", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* handle.submit(input(1, "Crash"));
        yield* observedSnapshot(handle, (snapshot) => snapshot.queuePaused === true);
        // Claude is started again for both. Until it is ready, they wait in the queue.
        fake.set({ holdStart: true });
        yield* handle.submit({ ...input(2, "Also this"), delivery: "steer" });
        yield* Effect.promise(() => starting(fake));
        expect(yield* queued(session)).toEqual(["Crash", "Also this"]);
        // Nothing runs, so neither can be used to steer.
        expect(String(yield* Effect.flip(handle.steerQueuedMessage(turnId(2))))).toContain(
          "The message is still queued",
        );
        expect(words(fake)).toEqual(["Crash"]);
        yield* handle.updateQueuedMessage(turnId(1), "Try again");
        yield* handle.setQueuePaused(false);
        yield* Effect.promise(() => releaseStart(fake));
        yield* settledCount(session, 2);
        expect(words(fake).slice(1)).toEqual(["Try again", "Also this"]);
      }),
    );
  }),
);

it.live("answers a message sent just after Stop, instead of stopping it too", () =>
  Effect.gen(function* () {
    const { root, env } = yield* setup();
    yield* Effect.promise(async () => {
      const settled: string[] = [];
      const session = await claude(env).open({
        sessionId,
        integrationId: "cake.claude",
        nativeRef: sessionId,
        workingDirectory: root,
        host: { resources: async () => ({ instructions: "" }) },
        emit: (event) => {
          if (event.type === "settled")
            settled.push(`${event.turnId}: ${event.outcome} ${event.result ?? ""}`.trim());
        },
      });
      try {
        await session.submit({ turnId: "first", text: "Keep working", delivery: "prompt" });
        await vi.waitFor(async () =>
          expect((await session.snapshot()).parts?.at(-1)).toMatchObject({ state: "running" }),
        );
        const stopping = session.stop();
        await session.submit({ turnId: "second", text: "Do this instead", delivery: "steer" });
        await stopping;
        await vi.waitFor(() =>
          expect(settled).toEqual(["first: aborted", "second: complete Echo: Do this instead"]),
        );
      } finally {
        await session.close();
      }
    });
  }),
);

it.live("asks Claude to go on when a restart cut a turn off, however its text was saved", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    const message = input(1, "Write a long file");
    yield* cake(
      Effect.gen(function* () {
        const { handle } = yield* openWatched;
        yield* handle.submit(message);
        yield* observedSnapshot(handle, ({ parts }) =>
          parts.some((part) => part.kind === "tool" && part.inputStreaming === true),
        );
      }),
    );
    yield* Effect.promise(() => fake.ended());
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle, settled } = session;
        expect(text((yield* handle.snapshot()).parts)).toEqual([
          "user: Write a long file",
          "assistant: I’ll write the new module now.",
        ]);
        yield* handle.recover([message]);
        yield* settledCount(session, 1);
        // The fake answers with what it was asked. The sentence from before is not the answer.
        expect(settled).toEqual([expect.stringMatching(/^1 complete Echo: <cake_context>/)]);
        expect(sent(fake)).toHaveLength(2);
      }),
    );
  }),
);

it.live("does not ask again for a turn that finished without a saved stop reason", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup({ unsaidStops: true });
    const message = input(1, "Hello");
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle, settled } = session;
        yield* handle.submit(message);
        yield* settledCount(session, 1);
      }),
    );
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle, settled } = session;
        yield* handle.recover([message]);
        yield* settledCount(session, 1);
        expect(settled).toEqual(["1 complete Echo: Hello"]);
        expect(sent(fake)).toHaveLength(1);
      }),
    );
  }),
);

it.live("warns when a session is not billed to the plan, although Settings shows one", () =>
  Effect.gen(function* () {
    const email = "ada@example.com";
    const { fake, env, cake } = yield* setup({
      projectAccount: { tokenSource: "ANTHROPIC_AUTH_TOKEN", email },
    });
    const { providers } = yield* Effect.promise(async () => claude(env).models!.catalog());
    expect(providers[0]?.authLabel).toBe("Max plan · ada@example.com");
    yield* cake(
      Effect.gen(function* () {
        const { handle, ask } = yield* openSession;
        // Said while the user is only looking, and again by the session itself.
        const warning = expect.objectContaining({
          tone: "warning",
          title: "This session isn’t using a Claude plan",
          detail: expect.stringContaining("Token from ANTHROPIC_AUTH_TOKEN · ada@example.com"),
        });
        const { parts } = yield* observedSnapshot(handle, (snapshot) => snapshot.parts.length > 0);
        expect(parts).toEqual([warning]);
        fake.set({ projectAccount: { apiKeySource: "apiKeyHelper", tokenSource: "none", email } });
        expect(yield* ask("Hello")).toMatchObject({ outcome: "complete" });
        expect(notices((yield* handle.snapshot()).parts)).toEqual([
          expect.objectContaining({
            detail: expect.stringContaining("API key from apiKeyHelper · ada@example.com"),
          }),
        ]);
        // Back on the plan.
        yield* kill(fake);
        fake.set({});
        yield* ask("Hello again");
        expect(notices((yield* handle.snapshot()).parts)).toEqual([]);
      }),
    );
  }),
);

/** The first line after the user's first message. */
const afterFirst = (lines: readonly string[]) =>
  lines.findIndex((line) => line.includes('"type":"user"')) + 1;
/** What can happen to Claude Code's file between two starts of Cake. */
const damages: Record<string, (lines: string[]) => string[] | undefined> = {
  "a line is damaged": (lines) =>
    lines.with(afterFirst(lines), lines[afterFirst(lines)]!.slice(0, 40)),
  "a line is missing": (lines) => lines.toSpliced(afterFirst(lines), 1),
  "its format changed": (lines) =>
    lines.map((line) => line.replaceAll('"message":', '"payload":').replaceAll('"type":', '"t":')),
  "the format of its messages changed": (lines) =>
    lines.map((line) => line.replaceAll('"content":', '"body":')),
  "it was deleted": () => undefined,
};
it.live.each(Object.keys(damages))(
  "warns and sends nothing by itself when Claude Code's file can't be trusted: %s",
  (name) =>
    Effect.gen(function* () {
      const { root, fake, cake } = yield* setup();
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          const { handle } = session;
          for (const [index, message] of ["Hello", "And now?", "Last"].entries()) {
            yield* handle.submit(input(index + 1, message));
            yield* settledCount(session, index + 1);
          }
        }),
      );
      const file = yield* transcriptOf(fake);
      yield* Effect.promise(async () => {
        await fake.ended();
        const lines = (await readFile(file, "utf8")).trimEnd().split("\n");
        const changed = damages[name]!(lines);
        if (changed) await writeFile(file, `${changed.join("\n")}\n`);
        else await rm(join(fake.config, "projects"), { recursive: true });
      });
      const title =
        name === "it was deleted"
          ? "Claude Code no longer has this conversation"
          : "Part of this conversation can’t be read";
      const warning = expect.objectContaining({ kind: "notice", tone: "warning", title });
      yield* cake(
        Effect.gen(function* () {
          const target = { sessionId, ...directories(root) };
          const cold = yield* (yield* CakeSessionRuntimes).inspect(target);
          expect(notices(cold.parts)).toEqual([warning]);
          const session = yield* openWatched;
          const { handle, settled, failures } = session;
          const { parts } = yield* handle.snapshot();
          expect(notices(parts)).toEqual([warning]);
          // Everything that can be read is still shown, not only the end.
          if (name.startsWith("a line")) expect(text(parts)).toContain("user: Hello");

          // Claude answered the first of these. Cake must not have it done twice.
          const theirs = delegated(5, "Theirs");
          yield* handle.recover([input(2, "And now?"), input(4, "New"), theirs]);
          yield* observedSnapshot(handle, (snap) => snap.queuePaused === true);
          expect(sent(fake)).toHaveLength(3);
          expect(yield* queued(session)).toContain("New");
          expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
          // Another session cannot see that queue, so it is told.
          expect((yield* queued(session)).join()).not.toContain("Theirs");
          yield* until(
            Effect.sync(() => settled),
            (all) => all.includes("5 failed"),
          );
          expect(settled.some((line) => line.startsWith("4 "))).toBe(false);
          expect(failures.get(turnId(5))).toContain("can’t tell whether Claude finished");
        }),
      );
    }),
);

it.live("starts over in a conversation that Claude Code deleted, and keeps saying so", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(Effect.flatMap(openSession, ({ ask }) => ask("Hello")));
    yield* Effect.promise(async () => {
      await fake.ended();
      await rm(join(fake.config, "projects"), { recursive: true });
    });
    const shown = [
      expect.objectContaining({ title: "Claude Code no longer has this conversation" }),
      expect.objectContaining({ text: "Anyone there?" }),
      expect.objectContaining({ text: "Echo: Anyone there?" }),
    ];
    yield* cake(
      Effect.gen(function* () {
        const { handle, ask } = yield* openSession;
        yield* ask("Anyone there?");
        expect((yield* handle.snapshot()).parts).toEqual(shown);
      }),
    );
    const { parts } = yield* cake(Effect.flatMap(openSession, ({ handle }) => handle.snapshot()));
    expect(parts).toEqual(shown);
  }),
);

it.live.each([{ anonymousCalls: false }, { anonymousCalls: true }])(
  "refuses a visual that has no row to appear on, and still does other work: %o",
  (state) =>
    Effect.gen(function* () {
      const { cake } = yield* setup({ ...state, unseenCalls: true });
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          const settled = yield* Fiber.join(yield* session.send("Show the test results"));
          expect(settled).toMatchObject({
            outcome: "failed",
            message: expect.stringContaining("could not find the call in the conversation"),
          });
          const help = yield* session.ask(`Call ${JSON.stringify({ command: "interview" })}`);
          expect(help.answer).toContain("interview.open");
        }),
      );
    }),
);

it.live("says that Claude Code is signed out, during a turn and before one", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const settled = yield* Fiber.join(yield* session.send("Lose the sign-in"));
        expect(settled).toMatchObject({
          outcome: "failed",
          message: expect.stringContaining("Run claude auth login in Terminal"),
        });
        fake.set({ signedIn: false });
        // Nothing is accepted, so the composer keeps the message.
        const refused = yield* Effect.flip(session.handle.prompt("Hello"));
        expect(String(refused)).toContain("Claude Code is signed out");
        expect((yield* session.handle.snapshot()).streaming).toBe(false);
        fake.set({});
        expect(yield* session.ask("Hello")).toMatchObject({ answer: "Echo: Hello" });
      }),
    );
  }),
);

const subagentRows = (parts: readonly UiPart[]) =>
  parts.flatMap((part) =>
    part.kind === "text" && part.role === "user"
      ? [[part.text, part.renderAs, part.subagentReport?.task]]
      : [],
  );

it.live("shows which subagent a report is from, after a restart and in a fork too", () =>
  Effect.gen(function* () {
    const { root, fake, cake } = yield* setup();
    const task = researchOrigin.task;
    const report = `Background subagent complete: ${task}\n\n${researchMarkdown}`;
    const known = [
      ["Start the comparison", undefined, undefined],
      [report, "markdown", task],
      [report, undefined, undefined],
    ];
    const result = {
      ...researchOrigin,
      projectPath: root,
      streaming: false,
      parts: [
        { id: "a", kind: "text", role: "assistant", status: "complete", text: researchMarkdown },
      ],
    };
    const place = { sessionId, ...directories(root) };
    const inspected = (id: string) =>
      Effect.flatMap(CakeSessionRuntimes, (sessions) =>
        sessions.inspect({ ...place, sessionId: id }),
      ).pipe(Effect.map(({ parts }) => subagentRows(parts)));
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const { handle } = session;
        const live: UiPart[] = [];
        yield* handle.updates.pipe(
          Stream.runForEach((update) =>
            Effect.sync(() => {
              if (update._tag === "Snapshot") live.push(...update.snapshot.parts);
              else if (update.event.type === "snapshot-updated")
                live.push(...update.event.snapshot.parts);
              else if (update.event.type === "part-updated") live.push(update.event.part);
            }),
          ),
          Effect.forkScoped,
        );
        yield* session.ask("Start the comparison");
        yield* handle.notifySubagentCompletion(result, turnId(1));
        yield* until(handle.currentTurnIds(), (ids) => ids.length === 0);
        // The user can paste a report, which stays the user's own message.
        yield* session.ask(report);
        const { parts } = yield* handle.snapshot();
        expect(subagentRows(parts)).toEqual(known);
        for (const row of subagentRows(live)) expect(known).toContainEqual(row);
        // Claude gets the same text as before.
        expect(sent(fake).slice(-2)).toEqual([
          [{ type: "text", text: report }],
          [{ type: "text", text: report }],
        ]);
        const answer = parts.findLast((part) => part.kind === "text" && part.role === "assistant");
        const through = { messageId: (answer?.kind === "text" && answer.entryId) || "" };
        const open = yield* handle.fork(through.messageId, "Branch");
        expect(yield* inspected(open.sessionId)).toEqual(known);
        const closed = yield* forkOriginal(place, {
          ...through,
          title: "Branch",
          destinationWorkingDirectory: root,
        });
        expect(yield* inspected(closed.sessionId)).toEqual(known);
      }),
    );
    yield* cake(
      Effect.gen(function* () {
        expect(yield* inspected(sessionId)).toEqual(known);
        const session = yield* openSession;
        expect(subagentRows((yield* session.handle.snapshot()).parts)).toEqual(known);
      }),
    );
  }),
);

it.live.each([{ source: "open" }, { source: "closed" }])(
  "forks a session that is $source, into a new worktree when it is closed",
  ({ source }) =>
    Effect.gen(function* () {
      const { root, fake, cake } = yield* setup();
      const worktree = join(root, "worktree");
      yield* Effect.promise(() => mkdir(worktree));
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          const chosen = { ...configuration, options: { effort: "high" } };
          yield* session.handle.applyConfiguration(chosen);
          const { rows } = yield* session.ask("Show the test results");
          const answer = (yield* session.handle.snapshot()).parts.at(-1);
          yield* session.ask("Something later");
          const entryId = (answer?.kind === "text" && answer.entryId) || "";
          const fork =
            source === "open"
              ? yield* session.handle.fork(entryId, "Branch")
              : yield* forkOriginal(
                  { sessionId, ...directories(root) },
                  { messageId: entryId, title: "Branch", destinationWorkingDirectory: worktree },
                );
          expect(fork.artifactPointers.map(({ lineageId }) => lineageId)).toEqual(["test-results"]);
          // The copy goes on with the same model and effort.
          const binding = yield* (yield* SessionBindingStorage).get(fork.sessionId);
          expect(binding?.configuration).toEqual(chosen);
          const saved = yield* (yield* SessionCardStorage).get(fork.sessionId);
          expect(saved.map(({ callId }) => callId)).toEqual(rows.map(({ id }) => id));
          const cold = yield* (yield* CakeSessionRuntimes).inspect({
            sessionId: fork.sessionId,
            ...directories(root),
            workingDirectory: source === "open" ? root : worktree,
          });
          expect(text(cold.parts)).toEqual([
            "user: Show the test results",
            "assistant: Two tests failed.",
          ]);
          expect(
            stable(cold.parts.filter((part): part is ToolPart => part.kind === "tool")),
          ).toEqual(stable(rows));
        }),
      );
      if (source === "open") return;
      // The copy also continues there.
      const { nativeRef } = yield* Effect.promise(async () => {
        const { readdirSync } = await import("node:fs");
        const projects = join(fake.config, "projects");
        const files = readdirSync(projects, { recursive: true }).map(String);
        const file = files.find((name) => name.endsWith(".jsonl") && !name.includes(sessionId));
        return { nativeRef: file!.split("/").at(-1)!.replace(".jsonl", "") };
      });
      const events: string[] = [];
      yield* Effect.promise(async () => {
        const plugin = claude({ HOME: root, PATH: "/usr/bin:/bin", ...fake.env });
        const session = await plugin.open({
          sessionId: "fork",
          integrationId: plugin.id,
          nativeRef,
          workingDirectory: worktree,
          host: { resources: async () => ({ instructions: "" }) },
          emit: (event) => {
            if (event.type === "settled")
              events.push(event.result ?? event.message ?? event.outcome);
          },
        });
        await session.submit({ turnId: "x", text: "Here", delivery: "prompt" });
        await vi.waitFor(() => expect(events).toHaveLength(1), 5000);
        await session.close();
      });
      expect(events).toEqual(["Echo: Here"]);
      expect(fake.log().find(({ args }) => args?.includes(`--resume=${nativeRef}`))).toMatchObject({
        cwd: expect.stringMatching(/worktree$/),
      });
    }),
);

it.live("refuses edits in a fresh read-only session, such as a chat's investigator", () =>
  Effect.gen(function* () {
    const { root, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const { runtime, ...rest } = options({
          cwd: root,
          sessionId: "investigator",
          sessionDir: join(root, "sessions"),
          agentDir: join(root, "agent"),
          newSession: true,
          initialConfiguration: configuration,
          readOnly: true,
        });
        const session = yield* (yield* CakeSessionRuntimes).acquire({ ...rest, runtime });
        const settled = yield* session.lifecycle.pipe(
          Stream.filter((event) => event._tag === "TurnSettled"),
          Stream.runHead,
          Effect.forkScoped,
        );
        yield* session.prompt("Fix the greeting");
        yield* Fiber.join(settled);
        const edit = (yield* session.snapshot()).parts.find(
          (part) => part.kind === "tool" && part.name === "edit",
        );
        expect(edit).toMatchObject({ state: "error" });
        expect(JSON.stringify(edit)).toContain("This session is read-only");
      }),
    );
  }),
);

it.live("starts a read-only subagent with nothing but its own instructions and few tools", () =>
  Effect.gen(function* () {
    const { root, fake, cake } = yield* setup();
    yield* Effect.promise(async () => {
      await writeFile(join(root, "AGENTS.md"), "Always write tests.");
      await mkdir(join(root, ".agents/skills/board"), { recursive: true });
      await writeFile(
        join(root, ".agents/skills/board/SKILL.md"),
        "---\nname: board\ndescription: Draw a board\n---\n",
      );
    });
    const edit = yield* cake(
      Effect.gen(function* () {
        const { runtime, ...rest } = options({
          cwd: root,
          sessionId: "investigator",
          sessionDir: join(root, "sessions"),
          agentDir: join(root, "agent"),
          newSession: true,
          initialConfiguration: configuration,
          auxiliary: true,
          projectInvestigation: true,
          readOnly: true,
          isolatedSystemPrompt: readOnlySubagentSystemPrompt({ projectReads: true }),
          messageParent: async () => undefined,
        });
        const session = yield* (yield* CakeSessionRuntimes).acquire({ ...rest, runtime });
        const settled = yield* session.lifecycle.pipe(
          Stream.filter((event) => event._tag === "TurnSettled"),
          Stream.take(2),
          Stream.runDrain,
          Effect.forkScoped,
        );
        yield* session.prompt("Fix the greeting");
        yield* session.prompt('Call {"command":"attachments.list"}');
        yield* Fiber.join(settled);
        return (yield* session.snapshot()).parts.find(
          (part) => part.kind === "tool" && part.name === "edit",
        );
      }),
    );
    // Without the tool Claude can't edit. If it is ever offered again, the call is still refused.
    expect(edit).toMatchObject({ state: "error" });
    expect(JSON.stringify(edit)).toContain("This session is read-only");

    const start = fake
      .log()
      .find(
        ({ event, args }) =>
          event === "start" &&
          args.includes(
            "--tools=Bash,Read,WebSearch,WebFetch,ToolSearch,TaskStop,Monitor,ListMcpResourcesTool,ReadMcpResourceTool,ReadMcpResourceDirTool",
          ),
      );
    expect(start).toMatchObject({ instructionFiles: false, gitInstructions: false });
    // The user's own settings, with their hooks, deny rules and MCP servers, still apply.
    expect(start?.args.join(" ")).not.toMatch(/setting-sources|strict-mcp-config/);
    const { systemPrompt } = controls(fake, "initialize").find((request) => request.sdkMcpServers);
    expect(systemPrompt).toEqual([readOnlySubagentSystemPrompt({ projectReads: true }).trim()]);
    expect(JSON.stringify(sent(fake))).not.toMatch(/Always write tests|Draw a board/);

    const tools: { name: string; _meta: Record<string, boolean> }[] =
      fake.log().find(({ event }) => event === "tools")?.tools ?? [];
    const loaded = tools.filter(({ _meta }) => _meta["anthropic/alwaysLoad"]);
    expect(tools.map(({ name }) => name)).toEqual(["message_parent", "cake"]);
    expect(loaded.map(({ name }) => name)).toEqual(["message_parent"]);
    // Every lookup pays for this. Before you raise the limit, name the task that fails without it.
    expect(JSON.stringify([systemPrompt, loaded]).length).toBeLessThan(2_000);
  }),
);

it.live("goes on with a read-only fork from the parent's session, prompt and tools", () =>
  Effect.gen(function* () {
    const { root, fake, cake } = yield* setup();
    const worktree = join(root, "worktree");
    yield* Effect.promise(() => mkdir(worktree));
    const { nativeRef } = yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* session.ask("Hello");
        const answer = (yield* session.handle.snapshot()).parts.at(-1);
        const { sessionId: forkId } = yield* forkOriginal(
          { sessionId, ...directories(root) },
          {
            messageId: (answer?.kind === "text" && answer.entryId) || "",
            title: "Fork",
            destinationWorkingDirectory: worktree,
            fork: { readOnly: true, instructions: "The parent's saved prompt" },
          },
        );
        const { runtime, ...rest } = options({
          cwd: worktree,
          sessionId: forkId,
          sessionDir: join(root, "sessions"),
          agentDir: join(root, "agent"),
          newSession: false,
          // The parent has no such tool, so its fork cannot have it either.
          messageParent: async () => undefined,
        });
        const fork = yield* (yield* CakeSessionRuntimes).acquire({ ...rest, runtime });
        const settled = yield* fork.lifecycle.pipe(
          Stream.filter((event) => event._tag === "TurnSettled"),
          Stream.runHead,
          Effect.forkScoped,
        );
        yield* fork.prompt("Fix the greeting");
        yield* Fiber.join(settled);
        const { parts } = yield* fork.snapshot();
        // The parent's rows are there, marked as such.
        const inherited = parts.filter((part) => part.originalHistory);
        expect(text(inherited)).toEqual(["user: Hello", expect.stringMatching(/^assistant: /)]);
        expect(text(parts.slice(inherited.length))[0]).toBe("user: Fix the greeting");
        const edit = parts.find((part) => part.kind === "tool" && part.name === "edit");
        expect(edit).toMatchObject({ state: "error" });
        expect(JSON.stringify(edit)).toContain("This session is read-only");
        const binding = yield* (yield* SessionBindingStorage).get(forkId);
        if (!binding) throw new Error("Expected a binding");
        return binding;
      }),
    );
    // It resumes the copy of the parent's session, and offers the tools the parent has.
    const starts = fake.log().filter(({ event }) => event === "start");
    const resumed = starts.find(({ args }) => args.includes(`--resume=${nativeRef}`));
    expect(resumed?.cwd).toMatch(/worktree$/);
    const context = fake
      .log()
      .find(({ event, session }) => event === "context" && session === nativeRef);
    expect(JSON.stringify(context?.messages)).toContain("Hello");
    const initialize = controls(fake, "initialize");
    expect(JSON.stringify(initialize.at(-1))).toContain("The parent's saved prompt");
    const parent = starts.find(({ args }) => args.includes(`--session-id=${sessionId}`));
    const toolsOf = (args: string[] = []) =>
      args.filter((arg) => /^--(?:(?:dis)?allowed-?)?tools/i.test(arg));
    expect(toolsOf(parent?.args)).toHaveLength(1);
    expect(toolsOf(resumed?.args)).toEqual(toolsOf(parent?.args));
  }),
);

it.live("runs the commands of a Project Session in a shell without a time limit", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const command = { command: "echo finished" };
        const { answer } = yield* session.ask(`Run in the shell ${JSON.stringify(command)}`);
        expect(answer).toBe("finished\n");
      }),
    );
    expect(JSON.stringify(controls(fake, "apply_flag_settings"))).not.toContain("SHELL");
  }),
);

it.live("refuses file edits in a Project Chat, but offers the same tools as Cake Chat", () =>
  Effect.gen(function* () {
    const { root, fake, cake } = yield* setup();
    const edit = Effect.fnUntraced(function* (id: string, editsFiles: boolean, refusal?: string) {
      const { runtime, ...rest } = options({
        cwd: root,
        sessionId: id,
        sessionDir: join(root, "sessions"),
        agentDir: join(root, "agent"),
        newSession: true,
        initialConfiguration: configuration,
        chatSource: {
          address: "chat",
          instructions: "The chat's own prompt",
          editsFiles,
          refusal: async () => refusal,
          continueElsewhere: () => false,
          afterTool: () => undefined,
          limitShell: async (shell) => shell,
          skillLoaded: () => undefined,
          setModel: async () => undefined,
        },
      });
      const session = yield* (yield* CakeSessionRuntimes).acquire({ ...rest, runtime });
      const settled = yield* session.lifecycle.pipe(
        Stream.filter((event) => event._tag === "TurnSettled"),
        Stream.runHead,
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* session.prompt("Fix the greeting");
      yield* Fiber.join(settled);
      const { parts } = yield* session.snapshot();
      return parts.find((part) => part.kind === "tool" && part.name === "edit");
    });
    const project = "50000000-0000-4000-8000-000000000001";
    const global = "50000000-0000-4000-8000-000000000002";
    const discussion = "50000000-0000-4000-8000-000000000003";
    yield* cake(
      Effect.gen(function* () {
        const refused = yield* edit(project, false);
        expect(refused).toMatchObject({ state: "error" });
        expect(JSON.stringify(refused)).toContain("This session is read-only");
        expect(yield* edit(global, true)).toMatchObject({ state: "success" });
        const discussing = yield* edit(discussion, true, "Ask the user before acting.");
        expect(discussing).toMatchObject({ state: "error" });
        expect(JSON.stringify(discussing)).toContain("Ask the user before acting.");
      }),
    );
    const toolsOf = (id: string) =>
      fake
        .log()
        .flatMap(({ event, args }) =>
          event === "start" && args.includes(`--session-id=${id}`) ? [args] : [],
        )
        .flat()
        .filter((arg: string) => /^--(?:(?:dis)?allowed-?)?tools/i.test(arg));
    expect(toolsOf(project)).toHaveLength(1);
    expect(toolsOf(project)).toEqual(toolsOf(global));
  }),
);

it.live("recovers after Cake restarts: answered, interrupted and unsent messages", () =>
  Effect.gen(function* () {
    const { root, fake } = yield* setup();
    const env = { HOME: root, PATH: "/usr/bin:/bin", ...fake.env };
    const id = "30000000-0000-4000-8000-00000000000a";
    const turn = (index: number) => `40000000-0000-4000-8000-00000000000${index}`;
    const open = async (settled: string[]) =>
      claude(env).open({
        sessionId: id,
        integrationId: "cake.claude",
        nativeRef: id,
        workingDirectory: root,
        host: { resources: async () => ({ instructions: "" }) },
        emit: (event) => {
          if (event.type === "settled")
            settled.push(`${event.turnId.at(-1)} ${event.outcome} ${event.result ?? ""}`.trim());
        },
      });
    const input = (index: number, text: string) =>
      ({ turnId: turn(index), text, delivery: "prompt" }) as const;
    yield* Effect.promise(async () => {
      const before: string[] = [];
      const first = await open(before);
      await first.submit(input(1, "Hello"));
      await vi.waitFor(() => expect(before).toEqual(["1 complete Echo: Hello"]));
      await first.submit(input(2, "Keep working"));
      await vi.waitFor(async () =>
        expect((await first.snapshot()).parts?.at(-1)).toMatchObject({ state: "running" }),
      );
      await first.close();

      const inputs = [input(1, "Hello"), input(2, "Keep working"), input(3, "Never sent")];
      const after: string[] = [];
      const second = await open(after);
      expect(await second.receipt?.(turn(1))).toBe("consumed");
      expect(await second.receipt?.(turn(3))).toBeUndefined();
      await second.recover?.(inputs, false);
      await vi.waitFor(() => expect(after).toHaveLength(3), 5000);
      expect(after[0]).toBe("1 complete Echo: Hello");
      expect(after[1]).toMatch(/^2 complete/);
      expect(after[2]).toBe("3 complete Echo: Never sent");
      const { parts = [] } = await second.snapshot();
      // The request to continue is Cake's, so it does not look like something the user typed.
      expect(parts.filter((part) => part.kind === "text" && part.role === "user")).toHaveLength(3);
      await second.close();

      // After a Stop, nothing starts again by itself.
      const paused: string[] = [];
      const third = await open(paused);
      const starts = fake.log().filter(({ event }) => event === "start").length;
      await third.recover?.([input(4, "Held")], true);
      expect((await third.queue?.list())?.map(({ text }) => text)).toEqual(["Held"]);
      expect(await third.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
      expect(paused).toEqual([]);
      expect(
        fake
          .log()
          .filter(({ event, args }) => event === "start" && args.includes(`--resume=${id}`)),
      ).toHaveLength(1);
      expect(starts).toBeGreaterThan(0);
      await third.close();
    });
  }),
);

/** What the newest `claude` that went on with a session had in its context. */
const resumedContext = (fake: ReturnType<typeof installFakeClaude>) => {
  const { session, messages } = fake.log().findLast(({ event }) => event === "context") ?? {};
  return {
    session,
    messages: (messages ?? []).map(({ role, content }: any) => ({
      role,
      types: typeof content === "string" ? ["text"] : content.map(({ type }: any) => type),
      text: typeof content === "string" ? content : content.at(-1).text,
    })),
  };
};
const nativeRefOf = Effect.gen(function* () {
  return (yield* (yield* SessionBindingStorage).get(sessionId))?.nativeRef ?? "";
});
const userMessages = (fake: ReturnType<typeof installFakeClaude>) =>
  fake.log().filter(({ event }) => event === "user").length;
const prunedTitle = "Tool activity removed from Claude’s context";
const said = (role: string, text: string) => ({ role, types: ["text"], text });
const greeting = [
  said("user", "Fix the greeting"),
  said("assistant", "I’ll fix the typo first."),
  said("assistant", "The greeting now says **Hello**."),
];

it.live("knows how full the context is as soon as a turn has ended", () =>
  Effect.gen(function* () {
    const { cake } = yield* setup({ countsAfter: 200 });
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        for (const turn of [1, 2]) {
          yield* session.handle.submit(input(turn, "Fix the greeting"));
          yield* settledCount(session, turn);
          const { usage } = yield* session.handle.snapshot();
          expect(usage?.context?.tokens).toBe(1000 * turn);
        }
      }),
    );
  }),
);

it.live("measures the context again after a compaction, in a turn and for a turn of its own", () =>
  Effect.gen(function* () {
    const { root, fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const tokens = Effect.map(session.handle.snapshot(), ({ usage }) => usage?.context?.tokens);
        yield* session.ask("Hello");
        expect(yield* tokens).toBe(1000);
        // Claude Code doesn't say that a model was used for this.
        yield* session.ask("/compact");
        expect(yield* tokens).toBe(400);

        const settled = yield* session.send("Compact and go on");
        fake.signal("compact", "now");
        fake.signal("step", "now");
        yield* Fiber.join(settled);
        expect(yield* tokens).toBe(700);
        // What it had used so far is still known.
        expect((yield* session.handle.snapshot()).usage?.tokens.total).toBeGreaterThan(0);
      }),
    );
    yield* cake(
      Effect.gen(function* () {
        const cold = yield* (yield* CakeSessionRuntimes).inspect({
          sessionId,
          ...directories(root),
        });
        expect(cold.usage?.context?.tokens).toBe(700);
      }),
    );
  }),
);

it.live("shows a compaction while the turn goes on, and never the size from before it again", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const context = Effect.map(session.handle.snapshot(), ({ usage }) => usage?.context);
        yield* session.ask("Hello");
        // Counted now, but Cake hears of it only after the compaction.
        fake.set({ counts: "late" });
        yield* session.ask("Hello again");
        fake.set({ counts: "never" });
        const settled = yield* session.send("Compact and go on");
        fake.signal("compact", "now");
        yield* observedSnapshot(session.handle, ({ parts }) =>
          parts.some(({ kind }) => kind === "compaction"),
        );
        const unknown = { tokens: null, contextWindow: 200000, percent: null };
        expect(yield* context).toEqual(unknown);
        fake.signal("count", "now");
        yield* until(
          Effect.sync(() => fake.log()),
          (log) => log.some((row) => row.event === "count-sent"),
        );
        expect(yield* context).toEqual(unknown);
        // A turn that ends without a count doesn't bring it back either.
        fake.signal("step", "now");
        yield* Fiber.join(settled);
        expect(yield* context).toEqual(unknown);
        fake.set({});
        yield* session.ask("And now?");
        expect((yield* context)?.tokens).toBe(700);
      }),
    );
  }),
);

it.live("prunes tool activity from Claude's context and keeps the original and every row", () =>
  Effect.gen(function* () {
    const { root, fake, cake } = yield* setup();
    const { before, original, source } = yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* handle.submit(input(1, "Fix the greeting"));
        yield* settledCount(session, 1);
        const original = yield* transcriptOf(fake);
        const source = yield* Effect.promise(() => readFile(original, "utf8"));
        const { parts, usage: full } = yield* observedSnapshot(handle, ({ usage }) =>
          Boolean(usage?.context),
        );
        expect(full?.context).toEqual({ tokens: 1000, contextWindow: 200000, percent: 0.5 });
        const told = userMessages(fake);

        expect(yield* handle.toolPruneIfIdle()).toEqual({ status: "compacted" });
        const next = yield* nativeRefOf;
        expect(next).not.toBe(sessionId);
        // The window stays on screen, and what the dialogue fills of it follows without a reply.
        expect((yield* handle.snapshot()).usage?.context?.contextWindow).toBe(200000);
        const { usage: measured } = yield* observedSnapshot(
          handle,
          ({ usage }) => usage?.context?.tokens != null,
        );
        expect(measured).toEqual({
          ...full,
          cache: undefined,
          context: { tokens: 30, contextWindow: 200000, percent: 0 },
        });
        // Nothing was sent to a model, and the original is exactly as it was.
        expect(userMessages(fake)).toBe(told);
        expect(yield* Effect.promise(() => readFile(original, "utf8"))).toBe(source);
        const after = yield* handle.snapshot();
        expect(stable(after.parts.slice(0, -1))).toEqual(stable(parts));
        expect(after.parts.at(-1)).toMatchObject({
          kind: "notice",
          title: prunedTitle,
          detail: expect.stringContaining(sessionId),
        });
        // Doing it again finds nothing to remove.
        expect(yield* handle.toolPruneIfIdle()).toEqual({ status: "unchanged" });
        expect(yield* nativeRefOf).toBe(next);

        yield* handle.submit(input(2, "And now?"));
        yield* settledCount(session, 2);
        expect(resumedContext(fake)).toEqual({ session: next, messages: greeting });
        expect(yield* Effect.promise(() => readFile(original, "utf8"))).toBe(source);
        const { usage } = yield* observedSnapshot(handle, ({ usage }) => Boolean(usage?.context));
        expect(usage?.cost).toBeCloseTo(0.02);
        return { before: yield* handle.snapshot(), original, source };
      }),
    );
    yield* cake(
      Effect.gen(function* () {
        const cold = yield* (yield* CakeSessionRuntimes).inspect({
          sessionId,
          ...directories(root),
        });
        expect(stable(cold.parts)).toEqual(stable(before.parts));
        const session = yield* openSession;
        const { handle } = session;
        expect(stable((yield* handle.snapshot()).parts)).toEqual(stable(before.parts));
        // Inputs from both sides of the prune are known, so a restart never sends them again.
        for (const index of [1, 2])
          expect(yield* handle.inputReceipt!(turnId(index))).toBe("consumed");
        yield* session.ask("Still there?");
        expect(resumedContext(fake)).toEqual({
          session: yield* nativeRefOf,
          messages: [...greeting, said("user", "And now?"), said("assistant", "Echo: And now?")],
        });

        // A copy can start at a message from before the prune and at one from after it.
        const entries = (yield* handle.snapshot()).parts.flatMap((part) =>
          part.kind === "text" && part.role === "assistant" && part.entryId ? [part.entryId] : [],
        );
        for (const entry of [entries[0]!, entries.at(-1)!])
          expect((yield* handle.fork(entry, "Copy")).sessionId).toBeTruthy();

        // The dialogue stays readable when Claude Code has deleted the original.
        expect(yield* Effect.promise(() => readFile(original, "utf8"))).toBe(source);
        yield* Effect.promise(() => rm(original));
        const alone = yield* (yield* CakeSessionRuntimes).inspect({
          sessionId,
          ...directories(root),
        });
        expect(text(alone.parts).slice(0, 5)).toEqual([
          "user: Fix the greeting",
          "assistant: I’ll fix the typo first.",
          "assistant: The greeting now says **Hello**.",
          "user: And now?",
          "assistant: Echo: And now?",
        ]);
      }),
    );
  }),
);

it.live("measures a pruned session even if nothing keeps it open", () =>
  Effect.gen(function* () {
    const { root, fake, cake } = yield* setup({ startsAfter: 300 });
    yield* cake(
      Effect.gen(function* () {
        const { handle, ask } = yield* openSession;
        yield* ask("Fix the greeting");
        expect(yield* handle.toolPruneIfIdle()).toEqual({ status: "compacted" });
      }),
    );
    const started = controls(fake, "initialize").length;
    yield* cake(
      Effect.gen(function* () {
        const sessions = yield* CakeSessionRuntimes;
        const size = yield* sessions.contextMetadata({ sessionId, ...directories(root) });
        expect(size).toMatchObject({ estimatedTokens: 30 });
        expect(size).not.toHaveProperty("cacheObservation");
      }),
    );
    // Asking for the size starts nothing.
    expect(controls(fake, "initialize")).toHaveLength(started);
  }),
);

it.live("keeps the context window on screen when Claude can't start after a prune", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const { handle } = session;
        yield* session.ask("Fix the greeting");
        yield* observedSnapshot(handle, ({ usage }) => Boolean(usage?.context));
        fake.set({ broken: "Out of order" });
        expect(yield* handle.toolPruneIfIdle()).toEqual({ status: "compacted" });
        const { usage, parts } = yield* handle.snapshot();
        expect(usage?.context).toEqual({ tokens: null, contextWindow: 200000, percent: null });
        expect(notices(parts).map(({ title }) => title)).toEqual([prunedTitle]);
        fake.set({});
        expect(yield* session.ask("Go on")).toMatchObject({ answer: "Echo: Go on" });
        yield* observedSnapshot(handle, ({ usage }) => usage?.context?.tokens === 1000);
      }),
    );
  }),
);

it.live("uses a model that was chosen while Claude started after a prune", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const { handle } = session;
        yield* session.ask("Fix the greeting");
        fake.set({ startsAfter: 500 });
        expect(yield* handle.toolPruneIfIdle()).toEqual({ status: "compacted" });
        yield* handle.setModel("claude", "haiku");
        expect(controls(fake, "set_model").at(-1)).toMatchObject({ model: "haiku" });
        expect(yield* session.ask("Go on")).toMatchObject({ answer: "Echo: Go on" });
      }),
    );
  }),
);

it.live("prunes what steered and interrupted turns did, but keeps what the user said", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* handle.submit(input(1, "Keep working"));
        yield* runningTool(session);
        expect(yield* handle.toolPruneIfIdle()).toEqual({ status: "busy" });
        expect((yield* Effect.flip(handle.toolPrune("any"))).message).toContain("busy");
        yield* handle.submit({ ...input(2, "Use the other file"), delivery: "steer" });
        yield* settledCount(session, 2);
        yield* handle.submit(input(3, "Keep working"));
        yield* runningTool(session);
        yield* handle.abort();
        yield* settledCount(session, 3);
        expect(yield* handle.toolPrune("any")).toMatchObject({ sessionId });
        yield* session.ask("Go on");
        const { messages } = resumedContext(fake);
        expect(messages.slice(0, 5)).toEqual([
          said("user", "Keep working"),
          said("assistant", "Working on it."),
          said("user", "Use the other file"),
          said("assistant", "Changed course: Use the other file"),
          said("user", "Keep working"),
        ]);
        expect(JSON.stringify(messages)).not.toMatch(/tool_use|tool_result/);
      }),
    );
  }),
);

it.live("prunes only what followed a compaction, and keeps its summary", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* session.ask("Hello");
        yield* session.ask("/compact");
        yield* session.ask("Fix the greeting");
        expect(yield* session.handle.toolPruneIfIdle()).toEqual({ status: "compacted" });
        yield* session.ask("Go on");
        expect(resumedContext(fake).messages).toEqual([
          said("user", "This session is being continued. Summary: greeting."),
          ...greeting,
        ]);
      }),
    );
  }),
);

it.live("prunes at its place in the queue, and sends what follows once, in order", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* handle.submit(input(1, "Keep working"));
        yield* runningTool(session);
        const add = (index: number, text: string) =>
          handle.submit({ ...input(index, text), delivery: "follow-up" });
        yield* add(2, "Before");
        const receipt = yield* handle.queueCommand("/toolprune");
        yield* add(3, "After");
        yield* add(4, "Last");
        expect(yield* queued(session)).toEqual(["Before", "/toolprune", "After", "Last"]);
        yield* handle.submit({ ...input(5, "Finish"), delivery: "steer" });
        yield* settledCount(session, 6);
        expect(session.settledIds.slice(2)).toEqual([
          turnId(2),
          receipt.itemId,
          turnId(3),
          turnId(4),
        ]);
        expect(session.failures.size).toBe(0);
        expect(words(fake)).toEqual(["Keep working", "Finish", "Before", "After", "Last"]);
        expect(resumedContext(fake).messages.at(-1)).toEqual(said("assistant", "Echo: Before"));
        expect(JSON.stringify(resumedContext(fake))).not.toContain("tool_");
      }),
    );
  }),
);

it.live("keeps a paused queue as it is while pruning, and finishes a queued prune later", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* handle.submit(input(1, "Keep working"));
        yield* runningTool(session);
        yield* handle.submit({ ...input(2, "Later"), delivery: "follow-up" });
        yield* handle.abort();
        yield* settledCount(session, 1);
        expect(yield* handle.toolPruneIfIdle()).toEqual({ status: "compacted" });
        expect(yield* handle.snapshot()).toMatchObject({ queuePaused: true, streaming: false });
        yield* handle.queueCommand("/toolprune");
        expect(yield* queued(session)).toEqual(["Later", "/toolprune"]);
      }),
    );
    // Asking for a prune was not asking to go on, however often Cake restarts.
    for (let restart = 0; restart < 2; restart += 1)
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          yield* session.replay;
          expect(yield* session.handle.snapshot()).toMatchObject({
            queuePaused: true,
            streaming: false,
          });
          expect(yield* queued(session)).toEqual(["Later", "/toolprune"]);
          expect(session.settled).toEqual([]);
          expect(words(fake)).toEqual(["Keep working"]);
        }),
      );
    // Resuming finishes both. Pruning again has nothing left to remove, and still settles.
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.replay;
        yield* session.handle.setQueuePaused(false);
        yield* settledCount(session, 2);
        expect(session.settled[0]).toBe("2 complete Echo: Later");
        expect(session.failures.size).toBe(0);
        expect(words(fake)).toEqual(["Keep working", "Later"]);
      }),
    );
  }),
);

it.live(
  "holds a queue that was paused while Claude worked, until it is resumed after a restart",
  () =>
    Effect.gen(function* () {
      const { fake, cake } = yield* setup();
      const prune = yield* cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          const { handle } = session;
          yield* handle.submit(input(1, "Keep working"));
          yield* runningTool(session);
          const { itemId } = yield* handle.queueCommand("/toolprune");
          yield* handle.submit({ ...input(2, "After"), delivery: "follow-up" });
          // Nothing is queued or stopped after this, so the pause alone must be saved.
          yield* handle.setQueuePaused(true);
          return itemId;
        }),
      );
      for (let restart = 0; restart < 2; restart += 1)
        yield* cake(
          Effect.gen(function* () {
            const session = yield* openWatched;
            yield* session.replay;
            if (restart === 0) yield* settledCount(session, 1);

            expect(session.settled).toEqual(restart === 0 ? ["1 aborted"] : []);
            expect(yield* session.handle.snapshot()).toMatchObject({
              queuePaused: true,
              streaming: false,
            });
            expect(yield* queued(session)).toEqual(["/toolprune", "After"]);
            expect(words(fake)).toEqual(["Keep working"]);
            expect(yield* nativeRefOf).toBe(sessionId);
          }),
        );
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          yield* session.replay;
          yield* session.handle.setQueuePaused(false);
          yield* settledCount(session, 2);
          expect(session.settledIds).toEqual([prune, turnId(2)]);
          expect(session.failures.size).toBe(0);
          expect(yield* nativeRefOf).not.toBe(sessionId);
        }),
      );
      // Everything is done, so another restart repeats nothing.
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          yield* session.replay;

          expect(session.settled).toEqual([]);
          expect(words(fake)).toEqual(["Keep working", "After"]);
        }),
      );
    }),
);

it.live.each(["write", "commit"] as const)(
  "stays with the original when the %s fails, and the queue goes on",
  (step) =>
    Effect.gen(function* () {
      const { root, fake, cake } = yield* setup();
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          const { handle } = session;
          yield* handle.submit(input(1, "Fix the greeting"));
          yield* settledCount(session, 1);
          const original = yield* transcriptOf(fake);
          const source = yield* Effect.promise(() => readFile(original, "utf8"));
          const locked =
            step === "write" ? join(original, "..") : join(root, "state", "session-bindings");
          yield* handle.submit(input(2, "Keep working"));
          yield* runningTool(session);
          yield* handle.queueCommand("/toolprune");
          yield* handle.submit({ ...input(3, "After"), delivery: "follow-up" });
          yield* Effect.promise(() => chmod(locked, 0o500));
          yield* handle.submit({ ...input(4, "Finish"), delivery: "steer" });
          yield* observedSnapshot(handle, ({ parts }) =>
            notices(parts).some(({ title }) => title === "Tool activity wasn’t removed"),
          ).pipe(Effect.ensuring(Effect.promise(() => chmod(locked, 0o700))));
          yield* observedSnapshot(handle, ({ parts }) =>
            text(parts).includes("assistant: Echo: After"),
          );
          yield* until(
            Effect.sync(() => session.settledIds.length),
            (count) => count === 5,
          );
          expect([...session.failures.values()]).toEqual([
            expect.stringMatching(/^Tool Prune failed\./),
          ]);
          expect(yield* nativeRefOf).toBe(sessionId);
          expect(words(fake).slice(-2)).toEqual(["Finish", "After"]);
          expect((yield* Effect.promise(() => readFile(original, "utf8"))).startsWith(source)).toBe(
            true,
          );
          // The same session works again, and so does pruning it.
          expect(yield* handle.toolPruneIfIdle()).toEqual({ status: "compacted" });
          expect(yield* session.ask("Go on")).toMatchObject({ answer: "Echo: Go on" });
        }),
      );
    }),
);

it.live("doesn't prune while something that Claude started is still running", () =>
  Effect.gen(function* () {
    const { cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* session.ask("Fix the greeting");
        yield* session.ask("Start a background agent");
        expect(yield* handle.toolPruneIfIdle()).toEqual({ status: "busy" });
        yield* handle.queueCommand("/toolprune");
        yield* handle.submit({ ...input(3, "Hello"), delivery: "follow-up" });
        yield* settledCount(session, 4);
        expect([...session.failures.values()]).toEqual([
          "Tool Prune failed. Something that Claude started is still running in the background.",
        ]);
        yield* session.ask("End the background agent");
        expect(yield* handle.toolPruneIfIdle()).toEqual({ status: "busy" });
        yield* session.ask("End the background command");
        expect(yield* handle.toolPruneIfIdle()).toEqual({ status: "compacted" });
      }),
    );
  }),
);

/** The integration alone, where the test decides when and whether the switch is saved. */
const openAlone = (
  { root, env }: { root: string; env: Record<string, string> },
  nativeRef: string,
  replaceNativeRef?: (next: string) => Promise<void>,
) =>
  Effect.promise(async () => {
    const plugin = claude(env);
    const dataDir = join(root, "data");
    await plugin.initialize?.({ dataDir });
    const settled: string[] = [];
    const session = await plugin.open({
      sessionId,
      integrationId: plugin.id,
      nativeRef,
      dataDir,
      workingDirectory: root,
      host: { resources: async () => ({ instructions: "" }) },
      emit: (event) => {
        if (event.type === "settled") settled.push(`${event.turnId.at(-1)} ${event.outcome}`);
      },
      ...(replaceNativeRef ? { replaceNativeRef } : {}),
    });
    return { session, settled };
  });
const waiting = (index: number, text: string) =>
  ({ turnId: turnId(index), text, delivery: "follow-up" }) as const;

it.live.each(["saved", "failed", "restarted"] as const)(
  "refuses to change a queued prune that is running, until it has %s",
  (ending) =>
    Effect.gen(function* () {
      const context = yield* setup();
      const { fake } = context;
      const reached = Promise.withResolvers<string>();
      const gate = Promise.withResolvers<void>();
      const { session, settled } = yield* openAlone(context, sessionId, async (next) => {
        reached.resolve(next);
        await gate.promise;
      });
      yield* Effect.promise(async () => {
        const queue = session.queue!;
        const list = async () => (await queue.list()).map(({ text }) => text);
        const refuses = async () => {
          for (const change of [
            () => queue.edit!(turnId(2), "Do this instead"),
            () => queue.remove(turnId(2)),
            () => queue.move!(turnId(2)),
            () => queue.move!(turnId(3), turnId(2)),
            () => queue.sendNow!(turnId(2)),
            () => queue.steer!(turnId(2)),
          ])
            await expect(change()).rejects.toThrow(/Tool Prune/);
          expect(await session.receipt?.(turnId(2))).toBe("pending");
        };
        await session.submit({ ...waiting(1, "Fix the greeting"), delivery: "prompt" });
        await vi.waitFor(() => expect(settled).toEqual(["1 complete"]), 5000);
        await session.submit(waiting(2, "/toolprune"));
        // Already before it has read anything, and still when all that is left is to switch.
        await refuses();
        await session.submit(waiting(3, "After"));
        await session.submit(waiting(4, "Last"));
        const next = await reached.promise;
        await refuses();
        expect(await list()).toEqual(["/toolprune", "After", "Last"]);
        // The rest of the queue is still the user's.
        await queue.edit!(turnId(3), "Changed");
        await queue.move!(turnId(4), turnId(3));
        expect(await list()).toEqual(["/toolprune", "Last", "Changed"]);
        expect(settled).toEqual(["1 complete"]);

        if (ending === "restarted") {
          const left = await queue.list();
          await session.close();
          gate.resolve();
          const again = await Effect.runPromise(openAlone(context, next, async () => undefined));
          await again.session.recover?.(left, false);
          await vi.waitFor(() => expect(again.settled).toHaveLength(3), 5000);
          expect(again.settled).toEqual(["2 complete", "4 complete", "3 complete"]);
          expect(settled).toEqual(["1 complete"]);
          await again.session.close();
        } else {
          if (ending === "saved") gate.resolve();
          else gate.reject(new Error("Disk full"));
          await vi.waitFor(() => expect(settled).toHaveLength(4), 5000);
          expect(settled).toEqual([
            "1 complete",
            ending === "saved" ? "2 complete" : "2 failed",
            "4 complete",
            "3 complete",
          ]);
          await expect(queue.remove(turnId(2))).rejects.toThrow("no longer queued");
          await session.close();
        }
        expect(words(fake)).toEqual(["Fix the greeting", "Last", "Changed"]);
      });
    }),
);

it.live("keeps what an original session does after a prune out of the pruned one", () =>
  Effect.gen(function* () {
    const context = yield* setup();
    const { root, fake, cake } = context;
    /** Goes on with a Claude session by itself, as in a terminal or another Cake session. */
    const goOn = (nativeRef: string, index: number, text: string) =>
      Effect.gen(function* () {
        const { session, settled } = yield* openAlone(context, nativeRef);
        yield* Effect.promise(async () => {
          await session.submit({ ...waiting(index, text), delivery: "prompt" });
          await vi.waitFor(() => expect(settled).toHaveLength(1), 5000);
          expect(await session.receipt?.(turnId(index))).toBe("consumed");
          await session.close();
        });
      });
    const expectSame = (parts: readonly UiPart[], later: readonly number[]) =>
      cake(
        Effect.gen(function* () {
          const target = { sessionId, ...directories(root) };
          const cold = yield* (yield* CakeSessionRuntimes).inspect(target);
          expect(stable(cold.parts)).toEqual(stable(parts));
          const { handle } = yield* openSession;
          expect(stable((yield* handle.snapshot()).parts)).toEqual(stable(parts));
          for (const index of later)
            expect(yield* handle.inputReceipt!(turnId(index))).toBeUndefined();
          for (const index of [1, 2])
            expect(yield* handle.inputReceipt!(turnId(index))).toBe("consumed");
        }),
      );
    const pruneAfter = (index: number, text: string) =>
      cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          yield* session.handle.submit(input(index, text));
          yield* settledCount(session, 1);
          expect(yield* session.handle.toolPruneIfIdle()).toEqual({ status: "compacted" });
          return {
            parts: (yield* session.handle.snapshot()).parts,
            original: yield* transcriptOf(fake),
            nativeRef: yield* nativeRefOf,
          };
        }),
      );

    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.handle.submit(input(1, "Send a subagent"));
        yield* settledCount(session, 1);
      }),
    );
    const first = yield* pruneAfter(2, "Fix the greeting");
    yield* goOn(sessionId, 5, "Fix the greeting");
    // The original can also ask its subagent for more, which goes to the subagent's own file.
    const step = { type: "tool_use", id: "toolu_later", name: "Bash", input: { command: "rm x" } };
    yield* Effect.promise(() =>
      appendFile(
        join(first.original.replace(/\.jsonl$/, ""), "subagents", "agent-a1.jsonl"),
        `${JSON.stringify({
          type: "assistant",
          uuid: "later",
          isSidechain: true,
          timestamp: new Date(Date.now() + 1000).toISOString(),
          message: { role: "assistant", content: [step] },
        })}\n`,
      ),
    );
    yield* expectSame(first.parts, [5]);

    // Pruned again, both of the sessions before it can go on.
    const second = yield* pruneAfter(3, "Fix the greeting");
    expect(second.nativeRef).not.toBe(first.nativeRef);
    yield* goOn(first.nativeRef, 6, "Fix the greeting");
    yield* goOn(sessionId, 7, "/compact");
    yield* expectSame(second.parts, [5, 6, 7]);

    // A session that was pruned before Cake noted the place, or whose original was rewritten.
    const file = join(root, "data", "sessions", `${second.nativeRef}.json`);
    const notes = JSON.parse(yield* Effect.promise(() => readFile(file, "utf8")));
    const { through, ...prunedFrom } = notes.prunedFrom;
    expect(through).toEqual(expect.any(String));
    for (const known of [prunedFrom, { ...prunedFrom, through: "gone" }]) {
      yield* Effect.promise(() => writeFile(file, JSON.stringify({ ...notes, prunedFrom: known })));
      yield* expectSame(second.parts, [5, 6, 7]);
    }

    // The original still has everything, and goes on with it.
    yield* goOn(sessionId, 8, "Hello");
    const source = yield* Effect.promise(() => readFile(first.original, "utf8"));
    for (const index of [1, 2, 5, 7, 8]) expect(source).toContain(turnId(index));
  }),
);

/** Restarts Cake twice, which must run nothing that waits, and then resumes the queue. */
const expectHeldUntilResumed = Effect.fn("Test.expectHeldUntilResumed")(function* (
  { fake, cake }: Effect.Success<ReturnType<typeof setup>>,
  before: readonly string[],
) {
  for (let restart = 0; restart < 2; restart += 1)
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.replay;

        expect(yield* session.handle.snapshot()).toMatchObject({
          queuePaused: true,
          streaming: false,
        });
        expect(yield* queued(session)).toEqual(["Held", "/toolprune", "Last"]);
        expect(session.settled).toEqual([]);
        expect(words(fake)).toEqual(before);
      }),
    );
  yield* cake(
    Effect.gen(function* () {
      const session = yield* openWatched;
      yield* session.replay;
      yield* session.handle.setQueuePaused(false);
      yield* settledCount(session, 3);
      expect(session.settledIds[0]).toBe(turnId(2));
      expect(session.settledIds[2]).toBe(turnId(3));
      expect(session.failures.size).toBe(0);
      expect(words(fake)).toEqual([...before, "Held", "Last"]);
    }),
  );
  yield* cake(
    Effect.gen(function* () {
      const session = yield* openWatched;
      yield* session.replay;

      expect(words(fake)).toEqual([...before, "Held", "Last"]);
    }),
  );
});
const hold = ({ handle }: Session) =>
  Effect.gen(function* () {
    yield* handle.submit({ ...input(2, "Held"), delivery: "follow-up" });
    yield* handle.queueCommand("/toolprune");
    yield* handle.submit({ ...input(3, "Last"), delivery: "follow-up" });
  });

it.live("holds what waits after a crash through a restart, until the queue is resumed", () =>
  Effect.gen(function* () {
    const context = yield* setup();
    const { fake, cake } = context;
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.handle.submit(input(1, "Keep working"));
        yield* runningTool(session);
        yield* hold(session);
        yield* kill(fake);
        yield* settledCount(session, 1);
        expect(session.settled).toEqual(["1 failed"]);
      }),
    );
    yield* expectHeldUntilResumed(context, ["Keep working"]);
  }),
);

it.live("answers a direct prompt past a paused queue, and still holds that after a restart", () =>
  Effect.gen(function* () {
    const context = yield* setup();
    const { fake, cake } = context;
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* handle.submit(input(1, "Keep working"));
        yield* runningTool(session);
        yield* hold(session);
        yield* handle.abort();
        yield* settledCount(session, 1);
        yield* handle.submit(input(4, "Direct"));
        yield* settledCount(session, 2);
        expect(session.settled.at(-1)).toBe("4 complete Echo: Direct");
        expect((yield* handle.snapshot()).queuePaused).toBe(true);
        // One that never reached Claude leaves the queue as it was, too.
        yield* kill(fake);
        fake.set({ signedIn: false });
        yield* Effect.flip(handle.submit({ ...input(5, "Go on"), skipPausedQueue: true }));
        expect((yield* handle.snapshot()).queuePaused).toBe(true);
        fake.set({});
      }),
    );
    yield* expectHeldUntilResumed(context, ["Keep working", "Direct"]);
  }),
);

it.live("holds what a restart could not send because Claude was signed out", () =>
  Effect.gen(function* () {
    const context = yield* setup();
    const { fake, cake } = context;
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.handle.submit(input(1, "Keep working"));
        yield* runningTool(session);
        yield* hold(session);
      }),
    );
    yield* Effect.promise(() => fake.ended());
    fake.set({ signedIn: false });
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.replay;
        yield* settledCount(session, 1);
        expect((yield* session.handle.snapshot()).queuePaused).toBe(true);
      }),
    );
    fake.set({});
    yield* expectHeldUntilResumed(context, ["Keep working"]);
  }),
);

it.live.each(["moved", "edited"] as const)(
  "never sends a prune to Claude that was %s to the front while Claude was starting",
  (change) =>
    Effect.gen(function* () {
      const context = yield* setup({ holdStart: true });
      const { fake } = context;
      const { session, settled } = yield* openAlone(context, sessionId, async () => undefined);
      yield* Effect.promise(async () => {
        const queue = session.queue!;
        await session.recover!(
          [waiting(1, "First"), waiting(2, change === "moved" ? "/toolprune" : "Second")],
          true,
        );
        const resumed = queue.pause!(false);
        await starting(fake);
        expect(sent(fake)).toEqual([]);
        if (change === "moved") await queue.move!(turnId(2), turnId(1));
        else await queue.edit!(turnId(1), "/toolprune");
        fake.signal("initialize", "ready");
        await resumed;
        await vi.waitFor(() => expect(settled).toHaveLength(2), 5000);
        const [prune, message] = change === "moved" ? [2, 1] : [1, 2];
        expect(settled.map((entry) => entry[0])).toEqual([`${prune}`, `${message}`]);
        expect(settled[1]).toBe(`${message} complete`);
        expect(words(fake)).toEqual([change === "moved" ? "First" : "Second"]);
        await session.close();
      });
    }),
);

it.live("holds the queue when it is paused again while Claude starts, also after a restart", () =>
  Effect.gen(function* () {
    const context = yield* setup();
    const { fake, cake } = context;
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.handle.submit(input(1, "Keep working"));
        yield* runningTool(session);
        yield* hold(session);
        yield* session.handle.setQueuePaused(true);
      }),
    );
    yield* Effect.promise(() => fake.ended());
    fake.set({ holdStart: true });
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* session.replay;
        yield* settledCount(session, 1);
        yield* handle.setQueuePaused(false);
        yield* Effect.promise(() => starting(fake));
        yield* handle.setQueuePaused(true);
        yield* Effect.promise(() => releaseStart(fake));
        expect(words(fake)).toEqual(["Keep working"]);
        expect(session.settled).toEqual(["1 aborted"]);
        expect((yield* handle.snapshot()).queuePaused).toBe(true);
      }),
    );
    fake.set({});
    yield* expectHeldUntilResumed(context, ["Keep working"]);
  }),
);

const starting = (fake: ReturnType<typeof installFakeClaude>) =>
  vi.waitFor(() => expect(fake.log().some((row) => row.event === "initializing")).toBe(true), 5000);
const releaseStart = async (fake: ReturnType<typeof installFakeClaude>) => {
  fake.signal("initialize", "ready");
  await vi.waitFor(
    () => expect(fake.log().some((row) => row.event === "initialized")).toBe(true),
    5000,
  );
};
/** The integration alone, with a Claude that waits for us to let it start. */
const startsSlowly = Effect.gen(function* () {
  const context = yield* setup({ holdStart: true });
  const { session, settled } = yield* openAlone(context, sessionId, async () => undefined);
  const queue = session.queue!;
  return {
    session,
    settled,
    queue,
    told: () => words(context.fake),
    list: async () => (await queue.list()).map(({ text }) => text),
    whileStarting: () => starting(context.fake),
    started: () => releaseStart(context.fake),
  };
});

it.live("keeps a follow-up that was sent to an idle Claude when the queue is paused in time", () =>
  Effect.gen(function* () {
    const claude = yield* startsSlowly;
    const { session, settled, queue, told, list } = claude;
    yield* Effect.promise(async () => {
      const first = session.submit(waiting(1, "First"));
      await claude.whileStarting();
      await session.submit(waiting(2, "Second"));
      await queue.pause!(true);
      await claude.started();
      await first;

      expect(told()).toEqual([]);
      expect(await list()).toEqual(["First", "Second"]);
      expect(await session.receipt?.(turnId(1))).toBe("pending");
      await queue.pause!(false);
      await vi.waitFor(() => expect(settled).toHaveLength(2), 5000);
      expect(settled).toEqual(["1 complete", "2 complete"]);
      expect(told()).toEqual(["First", "Second"]);
      await session.close();
    });
  }),
);

it.live("still sends a direct prompt when the queue is paused while Claude starts", () =>
  Effect.gen(function* () {
    const claude = yield* startsSlowly;
    const { session, settled, queue, told, list } = claude;
    yield* Effect.promise(async () => {
      const direct = session.submit({ ...waiting(1, "Direct"), delivery: "prompt" });
      await claude.whileStarting();
      await session.submit(waiting(2, "Held"));
      await queue.pause!(true);
      await claude.started();
      await direct;
      await vi.waitFor(() => expect(settled).toEqual(["1 complete"]), 5000);

      expect(told()).toEqual(["Direct"]);
      expect(await list()).toEqual(["Held"]);
      await session.close();
    });
  }),
);

it.live("sends only the message that the user sent now from a paused queue", () =>
  Effect.gen(function* () {
    const claude = yield* startsSlowly;
    const { session, settled, queue, told, list } = claude;
    yield* Effect.promise(async () => {
      await session.recover!(
        ["First", "/toolprune", "Third", "Fourth"].map((text, index) => waiting(index + 1, text)),
        true,
      );
      // Paused again while Claude starts, and then one of them is sent anyway.
      await queue.pause!(false);
      await claude.whileStarting();
      await queue.pause!(true);
      const sending = queue.sendNow!(turnId(3));
      await claude.started();
      await sending;
      await vi.waitFor(() => expect(settled).toEqual(["3 complete"]), 5000);
      // A prune releases nothing behind it either.
      await queue.sendNow!(turnId(2));
      expect(settled).toEqual(["3 complete", "2 complete"]);
      expect(told()).toEqual(["Third"]);
      expect(await list()).toEqual(["First", "Fourth"]);
      expect(await session.snapshot()).toMatchObject({ queuePaused: true });
      await session.close();
    });
  }),
);

const outline = (session: Session) =>
  Effect.map(session.handle.inspectSession({ kind: "context-outline" }), decodeContextInspection);
const starts = (fake: ReturnType<typeof installFakeClaude>) =>
  fake.log().flatMap(({ event, args }) => (event === "start" ? [args as string[]] : []));
const savedLines = (fake: ReturnType<typeof installFakeClaude>) =>
  Effect.flatMap(transcriptOf(fake), (file) => Effect.promise(() => readFile(file, "utf8")));

it.live("shows what Claude has in its context, from the program that runs", () =>
  Effect.gen(function* () {
    const { root, fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* session.ask("Hello");
        const before = [starts(fake).length, sent(fake).length, yield* savedLines(fake)];
        const { sources, tokens, notice } = yield* outline(session);
        const { usage } = yield* session.handle.snapshot();
        expect(tokens).toBe(usage?.context?.tokens);
        expect(notice).not.toContain("unavailable");
        const text = (id: string) => JSON.stringify(sources.find((source) => source.id === id));
        expect(text("cake-instructions")).toContain("mcp__cake__cake");
        expect(text("tools")).toContain("Executes a bash command");
        expect(text("skills")).toContain("Use it when the user mentions the inbox.");
        expect(text("instruction-files")).toContain(join(root, "AGENTS.md"));
        expect(text("messages")).toContain("Echo: Hello");
        // The meter asks for a summary. Only this view has Claude Code count everything.
        const asked = controls(fake, "get_context_usage").map(({ detail }) => detail);
        expect(asked.filter((detail) => detail === "full")).toHaveLength(1);
        expect(asked.at(-1)).toBe("full");
        expect([starts(fake).length, sent(fake).length, yield* savedLines(fake)]).toEqual(before);
      }),
    );
  }),
);

it.live("reads the context of a session that is not running without changing it", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup({ contextTokens: 38_000 });
    yield* cake(Effect.flatMap(openSession, ({ ask }) => ask("Hello")));
    const before = yield* savedLines(fake);
    const messages = sent(fake).length;
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const inspection = yield* outline(session);
        expect(inspection.tokens).toBe(38_000);
        expect(JSON.stringify(inspection.sources)).toContain("Echo: Hello");
        const resumed = starts(fake).filter((args) =>
          args.some((arg) => arg.startsWith("--resume")),
        );
        expect(resumed).toHaveLength(1);
        expect(resumed[0]).toContain("--no-session-persistence");
        expect(JSON.stringify(resumed[0])).toContain("disableAllHooks");
        yield* Effect.promise(() => fake.ended());
        // The next message goes to a program of its own, and to the same conversation.
        expect(sent(fake)).toHaveLength(messages);
        expect(yield* savedLines(fake)).toBe(before);
        expect(yield* session.ask("Go on")).toMatchObject({ outcome: "complete" });
      }),
    );
  }),
);

it.live("does not start Claude for the context of a session without a message", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const inspection = yield* outline(yield* openSession);
        expect(inspection).toEqual({
          sources: [],
          unavailable: expect.stringContaining("no messages yet"),
        });
        expect(starts(fake).every((args) => args.includes("--no-session-persistence"))).toBe(true);
        expect(controls(fake, "get_context_usage")).toEqual([]);
      }),
    );
  }),
);

it.live.each(["none", "unknown"] as const)(
  "still shows the sizes when Claude Code's notes about its requests are %s",
  (requestNotes) =>
    Effect.gen(function* () {
      const { cake } = yield* setup({ requestNotes, contextTokens: 38_000 });
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          yield* session.ask("Hello");
          const { sources, tokens, notice } = yield* outline(session);
          expect(tokens).toBe(38_000);
          expect(notice).toContain("text of some sources is unavailable");
          expect(sources.find(({ id }) => id === "tools")).toEqual({
            id: "tools",
            title: "Claude Code’s tools",
            tokens: 17_100,
          });
        }),
      );
    }),
);

it.live("says so when an integration can't tell what it sends", () =>
  Effect.gen(function* () {
    const { root, env } = yield* setup();
    const plugin = claude(env);
    const inspection = yield* inBackend(Effect.flatMap(openSession, outline), root, {
      ...plugin,
      open: async (request) => {
        const session = await plugin.open(request);
        return {
          snapshot: () => session.snapshot(),
          submit: (item) => session.submit(item),
          stop: () => session.stop(),
          close: () => session.close(),
        };
      },
    });
    expect(inspection).toEqual({
      sources: [],
      unavailable: "This integration doesn’t tell Cake what it sends to the model.",
    });
  }),
);
