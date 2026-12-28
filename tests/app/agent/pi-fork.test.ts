import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Effect, Stream } from "effect";
import type { DialogueEntry } from "../../../src/services/integrations/dialogue";
import { piHistoryPages } from "../../../src/services/pi/session-memory-history";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CakeSessionRuntimeOptions } from "../../../src/services/pi/runtime/cake-session-runtime";
import { createCakeSessionRuntime } from "../../../src/services/pi/runtime/cake-session-runtime";
import { forkWorkspaceSession } from "../../../src/services/pi/runtime/session-discovery";

type Json = Record<string, unknown>;
const cleanups: (() => Promise<unknown>)[] = [];
/** What the provider got, and the tool call it answers the next request with. */
let requests: string[] = [];
let nextCall: { name: string; arguments: Json } | undefined;
let root: string;
let agentDir: string;

const answer = (): Json[] => {
  const call = nextCall;
  nextCall = undefined;
  const item = call
    ? {
        type: "function_call",
        id: "fc_1",
        call_id: "call_1",
        name: call.name,
        arguments: JSON.stringify(call.arguments),
        status: "completed",
      }
    : {
        type: "message",
        id: "msg_1",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "Acknowledged.", annotations: [] }],
      };
  const usage = { input_tokens: 10, output_tokens: 2, total_tokens: 12 };
  return [
    { type: "response.created", response: { id: "resp_1" } },
    { type: "response.output_item.added", output_index: 0, item },
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: { id: "resp_1", status: "completed", output: [item], usage },
    },
  ];
};

beforeEach(async () => {
  requests = [];
  root = await mkdtemp(join(tmpdir(), "cake-pi-fork-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  agentDir = join(root, "agent");
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += String(chunk)));
    request.on("end", () => {
      requests.push(body);
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of answer()) response.write(`data: ${JSON.stringify(event)}\n\n`);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP test server");
  const provider = {
    name: "Fixture",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    apiKey: "fixture",
    api: "openai-responses",
    models: [
      {
        id: "fixture-model",
        name: "Fixture model",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 100_000,
        maxTokens: 1_024,
      },
    ],
  };
  await mkdir(join(agentDir, "extensions"), { recursive: true });
  await writeFile(
    join(agentDir, "extensions", "fixture-provider.ts"),
    `export default function (pi) { pi.registerProvider("fixture", ${JSON.stringify(provider)}); }\n`,
  );
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

const open = async (options: Partial<CakeSessionRuntimeOptions> & { cwd: string }) => {
  await mkdir(options.cwd, { recursive: true });
  const runtime = await createCakeSessionRuntime({
    agentDir,
    sessionDir: join(root, "chat-sessions"),
    initialConfiguration: {
      provider: "fixture",
      modelId: "fixture-model",
      thinkingLevel: "off",
      fastMode: false,
    },
    requestUi: async () => undefined,
    onEvent: () => undefined,
    ...options,
  });
  cleanups.push(async () => runtime.dispose());
  return runtime;
};

/** A chat's session that has answered once, and a read-only fork of it in another checkout. */
const parentAndFork = async () => {
  const instructions = "The chat's saved system prompt";
  const parent = await open({
    cwd: join(root, "chat"),
    newSession: true,
    chatSource: {
      address: "cake-chat",
      instructions,
      editsFiles: true,
      refusal: async () => undefined,
      continueElsewhere: () => false,
      afterTool: () => undefined,
      limitShell: async (shell) => shell,
      skillLoaded: () => undefined,
      setModel: async () => undefined,
    },
  });
  await parent.prompt("First question", "prompt", []);
  const entryId = (await parent.snapshot()).tree.at(-1)?.id;
  if (!entryId || !parent.sessionFile) throw new Error("Expected a saved reply");
  const checkout = join(root, "checkout");
  const sessionDir = join(root, "worker-sessions");
  const { sessionId } = forkWorkspaceSession(
    parent.sessionFile,
    join(root, "chat"),
    entryId,
    checkout,
    sessionDir,
    "Fork",
  );
  await mkdir(checkout);
  await writeFile(join(checkout, "AGENTS.md"), "Instructions of the other checkout");
  const fork = await open({
    cwd: checkout,
    sessionDir,
    sessionId,
    auxiliary: true,
    projectInvestigation: true,
    personalInstructions: async () => "Instructions for delegated work",
    // The parent has no such tool, so its fork cannot have it either.
    messageParent: async () => undefined,
    forkSourceDirectory: join(root, "chat-sessions"),
    fork: { readOnly: true, instructions },
  });
  return { parent, fork, checkout };
};

it("remembers only new speech in a live Pi fork and its relocated fork, even after losing both originals", async () => {
  const cwd = join(root, "project");
  const parent = await open({ cwd, newSession: true });
  await parent.prompt("This stays with the original.", "prompt", []);
  const question = "What about the lights?";
  await parent.prompt(question, "prompt", []);
  const leaf = (await parent.snapshot()).tree.at(-1)?.id;
  if (!leaf) throw new Error("Missing parent leaf");
  const branch = await parent.fork(leaf, "Lighting");
  const live: DialogueEntry[] = [];
  const child = await open({
    cwd,
    sessionId: branch.sessionId,
    onDialogue: async (batch) => {
      live.push(...batch.entries);
    },
  });
  await child.prompt(question, "prompt", []);
  expect(live.map((entry) => entry.text)).toEqual([question, "Acknowledged."]);
  const childLeaf = (await child.snapshot()).tree.at(-1)?.id;
  if (!childLeaf) throw new Error("Missing fork leaf");
  const destination = join(root, "other");
  const nested = forkWorkspaceSession(
    child.sessionFile,
    cwd,
    childLeaf,
    destination,
    join(root, "chat-sessions"),
    "More lighting",
  );
  const next: DialogueEntry[] = [];
  const grandchild = await open({
    cwd: destination,
    sessionId: nested.sessionId,
    onDialogue: async (batch) => {
      next.push(...batch.entries);
    },
  });
  await grandchild.prompt(question, "prompt", []);
  expect(next.map((entry) => entry.text)).toEqual([question, "Acknowledged."]);
  const replay = async (runtime: typeof parent) => {
    const pages = await Effect.runPromise(
      piHistoryPages(runtime.sessionFile, runtime.sessionId).pipe(Stream.runCollect),
    );
    expect(pages.at(-1)?.health.status).toBe("verified");
    return pages.flatMap((page) => page.entries.map(({ id, text }) => ({ id, text })));
  };
  await rm(parent.sessionFile);
  expect(await replay(child)).toEqual(live.map(({ id, text }) => ({ id, text })));
  await rm(child.sessionFile);
  expect(await replay(grandchild)).toEqual(next.map(({ id, text }) => ({ id, text })));
});

it("does not recover a markerless native copy from an ancestor's marker", async () => {
  const { fork } = await parentAndFork();
  await fork.prompt("Private inherited question", "prompt", []);
  const manager = SessionManager.open(fork.sessionFile);
  const leaf = manager.getLeafId();
  if (!leaf) throw new Error("Missing fork leaf");
  const file = manager.createBranchedSession(leaf);
  if (!file) throw new Error("Missing native fork");
  const pages = await Effect.runPromise(
    piHistoryPages(file, manager.getSessionId()).pipe(Stream.runCollect),
  );
  expect(pages.flatMap((page) => page.entries)).toEqual([]);
  expect(pages.at(-1)?.health.status).toBe("gap");
});

it("sends the provider what the parent would send, byte for byte", async () => {
  const { parent, fork } = await parentAndFork();
  await parent.prompt("The same message", "prompt", []);
  await fork.prompt("The same message", "prompt", []);
  const [, fromParent, fromFork] = requests;
  expect(fromParent).toContain("The chat's saved system prompt");
  expect(fromParent).toContain("First question");
  expect(fromParent).toContain('"name":"write"');
  expect(fromFork).toBe(fromParent);
});

it("refuses a read-only fork's write when the tool runs", async () => {
  const { fork, checkout } = await parentAndFork();
  nextCall = { name: "write", arguments: { path: "note.txt", content: "Changed" } };
  await fork.prompt("Write a note", "prompt", []);
  expect(requests.at(-1)).toContain("This session is read-only, so write is refused");
  expect(existsSync(join(checkout, "note.txt"))).toBe(false);
});
