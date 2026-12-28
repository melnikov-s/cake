import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vitest";
import type { CakeArtifactV1 } from "../../../src/contracts/artifacts/artifact-contract";
import type { ChatMemoryControl } from "../../../src/contracts/cake-chats/chat-memory-operations";
import type { ParentMessage } from "../../../src/contracts/conversations/agent-update";
import type { SessionCard } from "../../../src/contracts/conversations/session-card";
import type { CakeIntegration } from "../../../src/integration-sdk";
import { openSessionCards } from "../../../src/services/integrations/cards";
import { makeIntegrationHost } from "../../../src/layers/IntegrationHost";
import { configureCakeSessionRuntime } from "../../../src/layers/CakeOperations";
import {
  closeIntegrationQuestions,
  connectIntegrationHost,
  PreparedAgentHost,
  refreshIntegrationHost,
} from "../../../src/services/agent/runtime/agent-resources";
import browserPrompt from "../../../src/services/agent/runtime/prompts/browser.md?raw";
import { resolveCakeModelSelection } from "../../../src/domain/model-presets/cake-model-selection";
import { Git } from "../../../src/services/git/Git";

const integration: CakeIntegration = {
  id: "scripted",
  name: "Scripted",
  capabilities: { tools: true },
  async open() {
    throw new Error("Building the host must not open a session");
  },
};
const directory = () =>
  Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-integration-host-"))),
    (cwd) => Effect.promise(() => rm(cwd, { recursive: true, force: true })),
  );

it.effect(
  "supplies the session's project, preset, personal policy, skills and lazy local Git",
  () =>
    Effect.gen(function* () {
      const cwd = yield* directory();
      const skill = join(cwd, ".agents", "skills", "publish");
      yield* Effect.promise(async () => {
        await mkdir(skill, { recursive: true });
        await writeFile(
          join(skill, "SKILL.md"),
          "---\nname: publish\ndescription: Publish a package\n---\n",
        );
        await writeFile(join(cwd, "AGENTS.md"), "Project policy.");
      });
      const calls: string[] = [];
      let reads = 0;
      const host = yield* makeIntegrationHost(
        {
          runtime: {
            cwd,
            agentDir: join(cwd, "agent"),
            sessionId: "root:opaque",
            additionalSystemPrompt: "Session policy.",
            personalInstructions: async () => {
              reads++;
              return "Personal preference.";
            },
            sessionRelationshipPrompt: async () => "Family role.",
            initialConfiguration: {
              integration: integration.id,
              provider: "p",
              modelId: "m",
              thinkingLevel: "off",
              fastMode: false,
              preset: { id: "abc", prompt: "Preset instruction." },
            },
          },
        },
        integration,
      ).pipe(
        Effect.provideService(Git, {
          run: (path, args) =>
            Effect.sync(() => {
              calls.push(path);
              return args.join(" ");
            }),
        }),
      );
      // The native adapter uses the same granted operations and prepared fragments, without
      // assembling an extra gateway or reading live instructions on cold acquisition.
      const runtime = configureCakeSessionRuntime({
        integrationHost: host,
        cwd,
        agentDir: cwd,
        sessionDir: cwd,
        sessionId: "root:opaque",
        onEvent: () => undefined,
        requestUi: async () => undefined,
      });
      const native = PreparedAgentHost.access(host);
      expect(runtime.operations).toBeDefined();
      expect(runtime.operations).toBe(native?.operations);
      const fragments = yield* Effect.promise(
        () => native?.fragments() ?? Promise.reject(new Error("No native resources")),
      );
      expect(fragments.sections.join(" ")).toContain("Session policy.");
      expect(reads).toBe(0);
      const resources = yield* Effect.promise(() => host.resources());
      expect(reads).toBe(1);
      for (const value of [
        "Project policy.",
        "Session policy.",
        "Personal preference.",
        "Family role.",
        "Preset instruction.",
      ])
        expect(resources.instructions).toContain(value);
      expect(resources.instructions).not.toContain("Pi owns");
      expect(resources.skills?.map((s) => s.name)).toEqual([
        "cake:create-integration",
        "cake:prototype-ui",
        "publish",
      ]);
      expect(calls).toEqual([]);
      expect(
        yield* Effect.promise(() => host.workspace?.status?.() ?? Promise.resolve(null)),
      ).toContain("status");
      expect(calls).toEqual([cwd]);
    }),
);

it.effect(
  "grants only authorized commands; delegates to another integration and revokes tools with the lease",
  () =>
    Effect.gen(function* () {
      const cwd = yield* directory();
      const launches: unknown[] = [];
      const invoke = yield* Effect.scoped(
        Effect.gen(function* () {
          const selected = {
            integration: "other",
            provider: "p",
            modelId: "m",
            thinkingLevel: "off" as const,
            fastMode: false,
            options: { budget: 8 },
          };
          const host = yield* makeIntegrationHost(
            {
              runtime: {
                cwd,
                agentDir: cwd,
                sessionId: "caller:42",
                allowedCakeOperations: ["sessions.create-child"],
                initialConfiguration: {
                  ...selected,
                  integration: integration.id,
                  modelId: "original",
                },
                resolveModelSelection: (selection, caller) => {
                  if (!selection)
                    return resolveCakeModelSelection(selection, { presets: [] }, caller);
                  expect(selection).toBe("other preset");
                  return selected;
                },
                currentSessionControl: {
                  readPolicy: async () => {
                    throw new Error("unexpected");
                  },
                  resolved: () => false,
                  resolveDeferredStandalone: async () => {},
                  setResolved: async () => {},
                  createChildSession: async (input) => {
                    launches.push(input);
                    return { status: "accepted" };
                  },
                },
              },
            },
            integration,
          );
          const cake = host.tools?.find((tool) => tool.name === "cake");
          if (!cake) throw new Error("missing Cake tool");
          expect(yield* Effect.promise(() => cake.execute({ command: "sessions" }))).not.toContain(
            "sessions.send",
          );
          const execute = () =>
            cake.execute({
              command: "sessions.create-child",
              input: {
                title: "Child",
                assignment: { description: "Verify", body: "Check the patch" },
                model: "other preset",
                resultDelivery: "reply",
              },
            });
          expect(yield* Effect.promise(execute)).toEqual({
            command: "sessions.create-child",
            result: { status: "accepted" },
          });
          expect(launches).toEqual([
            expect.objectContaining({
              model: selected,
              resultDelivery: "reply",
              requestId: expect.any(String),
              senderContext: { usedTokens: null, windowTokens: null },
            }),
          ]);
          const inherit = () =>
            cake.execute({
              command: "sessions.create-child",
              input: {
                title: "Inherited",
                assignment: { description: "Check", body: "Check the branch" },
              },
            });
          yield* Effect.promise(inherit);
          expect(launches.at(-1)).toMatchObject({
            model: { integration: integration.id, modelId: "original" },
          });
          yield* refreshIntegrationHost(host, {
            ...selected,
            integration: integration.id,
            modelId: "reconfigured",
            preset: { id: "another", prompt: "Changed guidance" },
          });
          expect((yield* Effect.promise(() => host.resources())).instructions).toContain(
            "Changed guidance",
          );
          yield* Effect.promise(inherit);
          expect(launches.at(-1)).toMatchObject({
            model: { integration: integration.id, modelId: "reconfigured" },
          });
          return execute;
        }),
      );
      yield* Effect.promise(async () => {
        await expect(invoke()).rejects.toThrow();
      });
      expect(launches).toHaveLength(3);
    }),
);

it.effect(
  "keeps isolated worker and report-only authority separate and respects optional tools/workspaces",
  () =>
    Effect.gen(function* () {
      const cwd = yield* directory();
      const sent: ParentMessage[] = [];
      const runtime = {
        cwd,
        agentDir: cwd,
        sessionId: "worker",
        isolatedSystemPrompt: "Worker rules",
        auxiliary: true,
        allowedCakeOperations: [],
        messageParent: async (message: ParentMessage) => {
          sent.push(message);
        },
      };
      const host = yield* makeIntegrationHost({ runtime }, integration);
      expect(host.tools?.map((tool) => tool.name)).toEqual(["message_parent"]);
      expect(host.workspace).toBeUndefined();
      expect(yield* Effect.promise(() => host.resources())).toEqual({
        skills: [],
        instructions: "Worker rules",
      });
      expect(
        yield* Effect.promise(
          () => host.tools?.[0]?.execute({ text: " update " }) ?? Promise.resolve(null),
        ),
      ).toEqual({ delivered: true });
      yield* Effect.promise(
        () =>
          host.tools?.[0]?.execute({ text: "Which key?", blocked: true }) ?? Promise.resolve(null),
      );
      expect(sent).toEqual([{ text: "update" }, { text: "Which key?", blocked: true }]);
      const report = yield* makeIntegrationHost(
        { runtime: { ...runtime, reportOnly: true } },
        integration,
      );
      expect(report.tools).toEqual([]);
      expect(report.workspace).toBeUndefined();
      const remote = yield* makeIntegrationHost(
        { runtime: { cwd, agentDir: cwd, sessionId: "other" } },
        {
          ...integration,
          capabilities: {},
          workspace: async () => ({ workingDirectory: "remote" }),
        },
      );
      expect(remote.workspace?.workingDirectory).toBe("remote");
      expect(remote.tools).toEqual([]);
    }),
);

it.effect.each([
  { name: "tool-less local", tools: false, remote: false },
  { name: "tool-less remote", tools: false, remote: true },
  { name: "tool-capable remote", tools: true, remote: true },
  // A cloud agent may declare a remote workspace without supplying its own workspace service.
  { name: "declared cloud", tools: true, remote: "declared" as const },
])("gates Cake workflow and host-local resources for a $name agent", ({ tools, remote }) =>
  Effect.gen(function* () {
    const cwd = yield* directory();
    const skill = join(cwd, ".agents", "skills", "publish");
    yield* Effect.promise(async () => {
      await mkdir(skill, { recursive: true });
      await writeFile(
        join(skill, "SKILL.md"),
        "---\nname: publish\ndescription: Publish a package\n---\n",
      );
      await writeFile(join(cwd, "AGENTS.md"), "Project policy.");
    });
    const agentDir = join(cwd, "agent");
    const host = yield* makeIntegrationHost(
      {
        runtime: {
          cwd,
          agentDir,
          sessionId: "root:opaque",
          additionalSystemPrompt: "Session policy.",
          personalInstructions: async () => "Personal preference.",
          cakeChatSystemPrompt: () => "Cake Chat workflow.",
          messageParent: async () => undefined,
          initialConfiguration: {
            integration: integration.id,
            provider: "p",
            modelId: "m",
            thinkingLevel: "off",
            fastMode: false,
            preset: { id: "abc", prompt: "Preset instruction." },
          },
        },
      },
      {
        ...integration,
        capabilities: { tools, ...(remote === "declared" ? { remoteWorkspace: true } : null) },
        ...(remote === true ? { workspace: async () => ({ workingDirectory: "/remote" }) } : null),
      },
    );
    // Remote agents never receive the backend's local checkout as their workspace.
    expect(host.workspace?.workingDirectory).toBe(
      remote === true ? "/remote" : remote ? undefined : cwd,
    );
    const resources = yield* Effect.promise(() => host.resources());
    for (const kept of ["Session policy.", "Personal preference.", "Preset instruction."])
      expect(resources.instructions).toContain(kept);
    const workflow = ["<cake_system_prompt>", "Cake Chat workflow.", "cake-docs"];
    for (const text of workflow)
      if (tools) expect(resources.instructions).toContain(text);
      else expect(resources.instructions).not.toContain(text);
    expect(host.tools?.map((tool) => tool.name)).toEqual(tools ? ["message_parent", "cake"] : []);
    if (remote) {
      expect(resources.instructions).not.toContain("Project policy.");
      expect(resources.instructions).not.toContain(join(cwd, ".agents"));
      expect(resources.skills).toEqual([]);
    } else {
      expect(resources.instructions).toContain("Project policy.");
      expect(resources.skills?.map((s) => s.name)).toEqual([
        "cake:create-integration",
        "cake:prototype-ui",
        "publish",
      ]);
    }
  }),
);

it.effect.each([
  { name: "Project Session", browser: true, tools: true, runtime: {}, told: true },
  { name: "session without a desktop browser", browser: false, tools: true, runtime: {} },
  { name: "session whose integration has no tools", browser: true, tools: false, runtime: {} },
  {
    name: "automation run",
    browser: false,
    tools: true,
    runtime: { allowedCakeOperations: ["session.info"], additionalSystemPrompt: "Automation." },
  },
  {
    name: "project investigator",
    browser: false,
    tools: true,
    runtime: { auxiliary: true, projectInvestigation: true, allowedCakeOperations: [] },
  },
  {
    name: "general researcher",
    browser: false,
    tools: true,
    runtime: { auxiliary: true, isolatedSystemPrompt: "Research.", allowedCakeOperations: [] },
  },
])(
  "explains operating websites exactly when the agent has the browser commands: $name",
  ({ browser, tools, runtime, told = false }) =>
    Effect.gen(function* () {
      const cwd = yield* directory();
      const completed = async () => ({ status: "completed" as const, value: null });
      const host = yield* makeIntegrationHost(
        {
          runtime: {
            cwd,
            agentDir: join(cwd, "agent"),
            sessionId: "caller",
            ...runtime,
            ...(browser
              ? {
                  browserControl: {
                    enter: async () => undefined,
                    cdp: completed,
                    events: completed,
                  },
                }
              : null),
          },
        },
        { ...integration, capabilities: { tools } },
      );
      const cake = host.tools?.find((tool) => tool.name === "cake");
      const topics = cake ? yield* Effect.promise(() => cake.execute({})) : "";
      expect(String(topics).includes("browser —")).toBe(told);
      const { instructions } = yield* Effect.promise(() => host.resources());
      expect(instructions.split(browserPrompt.trim())).toHaveLength(told ? 2 : 1);
      // Pi appends these fragments itself, instead of reading the host's resources.
      const fragments = yield* Effect.promise(
        () => PreparedAgentHost.access(host)?.fragments() ?? Promise.reject(new Error("No access")),
      );
      expect(fragments.sections.join("\n").includes(browserPrompt.trim())).toBe(told);
    }),
);

const question = {
  protocol: "cake.request/v1",
  id: "choice",
  title: "Choose",
  responseSchema: { type: "object", properties: { answer: { type: "string" } } },
  view: { type: "form", fields: [{ id: "answer", label: "Answer", type: "text" }] },
  fallback: { markdown: "Choose an answer." },
} as const;
const widget = {
  id: "counter",
  title: "Counter",
  brief: "Count.",
  source: "export default function Counter() { return <p>1</p> }",
  fallback: { markdown: "A counter." },
};

/** A host over in-memory artifacts, with every Pi model path rigged to fail the test. */
const unused = async () => {
  throw new Error("Unused");
};
const unusedChatMemory: ChatMemoryControl = {
  link: unused,
  related: unused,
  outline: unused,
  health: unused,
  setSubject: unused,
  renameTopic: unused,
  search: unused,
  discussed: unused,
  read: unused,
  query: unused,
  promoteTopic: unused,
  recall: unused,
  currentTodoFor: unused,
  fileWork: unused,
  recordSent: unused,
  showResult: unused,
};
const currentTodo = "10000000-0000-4000-8000-000000000001";
const otherTodo = "10000000-0000-4000-8000-000000000002";
const interactiveHost = Effect.fn("Test.interactiveHost")(function* (
  acceptsImages = true,
  permanentChat = false,
) {
  const cwd = yield* directory();
  const saved: SessionCard[] = [];
  const shown: string[] = [];
  const persisted: CakeArtifactV1[] = [];
  const answer = Promise.withResolvers<{ answer: string } | undefined>();
  const asked = vi.fn();
  /** A mutation in progress: Cake has started saving and has not finished. */
  const saving = { started: Promise.withResolvers<void>(), finish: Promise.resolve() };
  const pi = vi.fn(async () => {
    throw new Error("A Pi model ran");
  });
  const cards = yield* openSessionCards(
    {
      get: () => Effect.succeed([]),
      list: () => Effect.succeed([]),
      put: (_sessionId, next) => Effect.sync(() => void saved.push(...next)),
      remove: () => Effect.void,
    },
    "caller",
  );
  const host = yield* makeIntegrationHost(
    {
      runtime: {
        cwd,
        agentDir: cwd,
        sessionId: "caller",
        ...(permanentChat
          ? {
              globalControl: { tools: [], invoke: async () => ({}) },
              chatMemory: {
                ...unusedChatMemory,
                showResult: async (todoId: string) => {
                  if (todoId !== currentTodo) throw new Error("The user is not discussing it");
                  shown.push(todoId);
                },
              },
            }
          : null),
        requestInterview: async (_record, signal) => {
          asked();
          return Promise.race([
            answer.promise,
            new Promise<undefined>((resolve) =>
              signal.addEventListener("abort", () => resolve(undefined), { once: true }),
            ),
          ]);
        },
        generateInlineWidget: pi,
        reviseInlineWidget: pi,
        renderAuthoredWidget: async ({ files }) => ({
          source: Object.values(files)[0] ?? "",
          preview: { mimeType: "image/png", data: "AAAA" },
          diagnostics: [],
          retain: async () => ({ digest: "a".repeat(64) }),
        }),
        persistArtifact: async (artifact) => {
          saving.started.resolve();
          await saving.finish;
          persisted.push(artifact);
          return {
            artifact,
            workspacePath: cwd,
            digest: "b".repeat(64),
            createdAt: "",
            updatedAt: "",
          };
        },
        resolveArtifact: async (reference) => ({
          record: {
            artifact: persisted.at(-1)!,
            workspacePath: cwd,
            digest: "b".repeat(64),
            createdAt: "",
            updatedAt: "",
          },
          metadata: {
            lineageId: "visual",
            kind: "html",
            exactRef: reference,
            stableRef: "cake://artifact/visual",
            selectedRevision: 1,
            latestRevision: 1,
            digest: "b".repeat(64),
            linkMode: "follow-latest",
            exactPath: join(cwd, "visual"),
            files: [],
          },
        }),
      },
    },
    integration,
    cards,
  );
  connectIntegrationHost(host, {
    acceptsImages: Effect.succeed(acceptsImages),
    runningTurns: () => ["turn"],
  });
  const cake = host.tools?.find((tool) => tool.name === "cake");
  if (!cake) throw new Error("Missing Cake tool");
  return { cake, answer, asked, saving, saved, shown, persisted, pi, host };
});

it.effect("keeps an integration's question open past five minutes and saves the late answer", () =>
  Effect.gen(function* () {
    const { cake, answer, saved } = yield* interactiveHost();
    yield* Effect.promise(async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        const input = { command: "interview.open", input: { request: question } };
        const pending = cake.call(input, { callId: "row-1" });
        await expect(cake.call(input, { callId: "row-1" })).rejects.toThrow("already running");
        await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
        expect(saved).toEqual([{ kind: "interview", callId: "row-1", request: question }]);
        answer.resolve({ answer: "late" });
        const result = { interviewId: "row-1", cancelled: false, value: { answer: "late" } };
        expect((await pending).value).toEqual(result);
        expect(saved.at(-1)).toEqual({
          kind: "interview",
          callId: "row-1",
          request: question,
          result,
        });
      } finally {
        vi.useRealTimers();
        vi.restoreAllMocks();
      }
    });
  }),
);

it.effect("keeps working for integrations that only use execute, without cards or widgets", () =>
  Effect.gen(function* () {
    const { cake, answer, saved, persisted, pi } = yield* interactiveHost();
    yield* Effect.promise(async () => {
      expect(
        await cake.execute({
          command: "html.present",
          input: { id: "visual", title: "Visual", html: "<p>Hi</p>" },
        }),
      ).toMatchObject({ command: "html.present", result: { lineageId: "visual", shown: false } });
      expect(persisted).toHaveLength(1);
      const asked = cake.execute({ command: "interview.open", input: { request: question } });
      answer.resolve({ answer: "yes" });
      expect(await asked).toMatchObject({ result: { value: { answer: "yes" } } });
      // There is no named row to put a card on, and no way to show the agent a screenshot.
      expect(saved).toEqual([]);
      await expect(cake.execute({ command: "widgets.present", input: { widget } })).rejects.toThrow(
        "must use call()",
      );
      expect(persisted).toHaveLength(1);
      expect(pi).not.toHaveBeenCalled();
    });
  }),
);

it.effect("marks the row from which a permanent chat shows a background result", () =>
  Effect.gen(function* () {
    const { cake, saved, shown } = yield* interactiveHost(true, true);
    const ordinary = yield* interactiveHost();
    yield* Effect.promise(async () => {
      const show = (todoId: string) => ({ command: "messages.show-result", input: { todoId } });
      await cake.call({ command: "messages.show-result.help" }, { callId: "help" });
      await expect(cake.call(show(otherTodo), { callId: "refused" })).rejects.toThrow(
        "not discussing",
      );
      const topic = { command: "messages.show-result", input: { topicId: "topic-other" } };
      await expect(cake.call(topic, { callId: "topic" })).rejects.toThrow("not discussing");
      expect(saved).toEqual([]);
      expect((await cake.call(show(currentTodo), { callId: "row-1" })).value).toEqual({
        shown: true,
      });
      expect(saved).toEqual([{ kind: "show-result", callId: "row-1" }]);
      // Without a row the chat could not tell where the result starts, so the agent must know.
      await expect(cake.execute(show(currentTodo))).rejects.toThrow("cannot show it");
      expect(shown).toEqual([currentTodo]);
      // A Project Session's turns are all in its chat.
      await ordinary.cake.call(show(currentTodo), { callId: "row-1" }).catch(() => undefined);
      expect(ordinary.saved).toEqual([]);
    });
  }),
);

it.effect("refuses a widget from a text-only model instead of using Pi", () =>
  Effect.gen(function* () {
    const { cake, persisted, pi } = yield* interactiveHost(false);
    yield* Effect.promise(async () => {
      await expect(
        cake.call({ command: "widgets.present", input: { widget } }, { callId: "row-1" }),
      ).rejects.toThrow("text-only");
      expect(persisted).toEqual([]);
      expect(pi).not.toHaveBeenCalled();
    });
  }),
);

it.effect("asks for source, not a brief for another model, and publishes only on acceptance", () =>
  Effect.gen(function* () {
    const { cake, persisted, saved, pi } = yield* interactiveHost();
    yield* Effect.promise(async () => {
      const { source: _source, ...brief } = widget;
      await expect(
        cake.call({ command: "widgets.present", input: { widget: brief } }, { callId: "row-1" }),
      ).rejects.toThrow("Invalid widgets.present input");
      const help = await cake.call({ command: "widgets.present.help" }, { callId: "row-2" });
      expect(help.value).toContain("You write this widget yourself");
      expect(help.value).toContain("cakeArtifact");
      const draft = await cake.call(
        { command: "widgets.present", input: { widget } },
        { callId: "row-3" },
      );
      expect(draft.content.at(-1)).toEqual({ type: "image", mimeType: "image/png", data: "AAAA" });
      expect(persisted).toEqual([]);
      const { candidate } = draft.value as { candidate: string };
      const accept = { command: "widgets.present", input: { accept: candidate } };
      expect((await cake.call(accept, { callId: "row-4" })).value).toMatchObject({
        artifactId: "counter",
        exactRef: "cake://artifact/counter@r1",
      });
      expect(persisted).toEqual([
        expect.objectContaining({
          kind: "widget",
          payload: expect.objectContaining({
            source: widget.source,
            browser: { digest: "a".repeat(64) },
          }),
        }),
      ]);
      expect(saved.map((card) => [card.kind, card.callId])).toEqual([["artifact", "row-4"]]);
      await expect(cake.call(accept, { callId: "row-5" })).rejects.toThrow("no longer held");
      expect(pi).not.toHaveBeenCalled();
    });
  }),
);

it.effect("ends only questions with their turn; a mutation already running finishes", () =>
  Effect.gen(function* () {
    const { cake, asked, saving, persisted, host } = yield* interactiveHost();
    const endTurn = () => closeIntegrationQuestions(host, (turnIds) => turnIds.includes("turn"));
    const ask = { command: "interview.open", input: { request: question } };
    const visual = {
      command: "html.present",
      input: { id: "visual", title: "Visual", html: "<p>Hi</p>" },
    };
    yield* Effect.promise(async () => {
      const finish = Promise.withResolvers<void>();
      saving.finish = finish.promise;
      const mutation = cake.call(visual, { callId: "row-1" });
      const questions = [cake.call(ask, { callId: "row-2" }), cake.execute(ask)].map((pending) =>
        pending.catch((error: unknown) => String(error)),
      );
      await saving.started.promise;
      await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
      endTurn();
      expect(await Promise.all(questions)).toEqual([
        "Error: The turn that asked this question has ended",
        "Error: The turn that asked this question has ended",
      ]);
      expect(persisted).toEqual([]);
      finish.resolve();
      expect((await mutation).value).toMatchObject({ lineageId: "visual" });
      expect(persisted).toHaveLength(1);
    });
  }),
);

it.effect("never asks once the turn has ended, even if the call began before", () =>
  Effect.gen(function* () {
    const { cake, asked, host } = yield* interactiveHost();
    yield* Effect.promise(async () => {
      const late = cake
        .execute({ command: "interview.open", input: { request: question } })
        .catch((error: unknown) => String(error));
      closeIntegrationQuestions(host, () => true);
      expect(await late).toContain("has ended");
      expect(asked).not.toHaveBeenCalled();
    });
  }),
);
