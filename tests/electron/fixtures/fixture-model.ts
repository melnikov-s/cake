import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";

/**
 * Runtime startup requires a saved Session model or a Cake default preset (81eb383b); without
 * one, a new Session shows "Choose a model to continue" and never starts its runtime, so
 * extensions, the session_start hook and commands never run.
 */
export interface FixtureModelOptions {
  /** OpenAI-compatible base URL, for example `http://127.0.0.1:1/v1` when never prompted. */
  readonly baseUrl: string;
  readonly provider?: string;
  readonly modelId?: string;
  readonly name?: string;
}

const fixtureModelPresetId = "00000000-0000-4000-8000-0000000000f1";

/** Writes Pi's models.json with one local OpenAI-compatible model. */
export async function writeFixtureModels(cakeHome: string, options: FixtureModelOptions) {
  const provider = options.provider ?? "fixture";
  const modelId = options.modelId ?? "fixture-model";
  await mkdir(join(cakeHome, "pi"), { recursive: true });
  await writeFile(
    join(cakeHome, "pi", "models.json"),
    JSON.stringify({
      providers: {
        [provider]: {
          baseUrl: options.baseUrl,
          apiKey: "fixture",
          api: "openai-completions",
          models: [
            {
              id: modelId,
              name: options.name ?? "Fixture model",
              reasoning: false,
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 128_000,
              maxTokens: 1_024,
            },
          ],
        },
      },
    }),
  );
  return { provider, modelId };
}

/** Application-state fields that make the fixture model the Cake default preset. */
export function fixtureDefaultPreset(options: Omit<FixtureModelOptions, "baseUrl"> = {}) {
  return {
    modelPresets: [
      {
        id: fixtureModelPresetId,
        name: options.name ?? "Fixture model",
        provider: options.provider ?? "fixture",
        modelId: options.modelId ?? "fixture-model",
        thinkingLevel: "off",
        fastMode: false,
      },
    ],
    defaultModelPresetId: fixtureModelPresetId,
  } as const;
}

/** Session JSONL entry that saves the fixture model on a seeded Session. */
export function fixtureModelChange(
  timestamp: string,
  options: Omit<FixtureModelOptions, "baseUrl"> & { readonly id?: string } = {},
) {
  return {
    type: "model_change",
    id: options.id ?? "model",
    parentId: null,
    timestamp,
    provider: options.provider ?? "fixture",
    modelId: options.modelId ?? "fixture-model",
  } as const;
}

/** One OpenAI-compatible streaming chunk. */
function fixtureChunk(delta: object, finishReason: string | null = null) {
  return `data: ${JSON.stringify({
    id: "fixture",
    object: "chat.completion.chunk",
    created: 0,
    model: "fixture-model",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
}

/** A complete streamed assistant text reply. */
export const fixtureTextReply = (text: string) =>
  fixtureChunk({ role: "assistant", content: text }) +
  fixtureChunk({}, "stop") +
  "data: [DONE]\n\n";

/** A complete streamed tool call. */
export const fixtureToolCall = (id: string, name: string, input: object) =>
  fixtureChunk({
    role: "assistant",
    tool_calls: [
      {
        index: 0,
        id,
        type: "function",
        function: { name, arguments: JSON.stringify(input) },
      },
    ],
  }) +
  fixtureChunk({}, "tool_calls") +
  "data: [DONE]\n\n";

/** A complete streamed Cake operation call. */
export const fixtureCakeCall = (id: string, invocation: { command: string; input?: object }) =>
  fixtureToolCall(id, "cake", invocation);

/**
 * Cake utility-model requests (utilityWork.ts): to-do descriptions, titles, labels, session
 * descriptions, worktree names and prompt post-processing. They are not chat turns, so fixture servers
 * that count or script assistant turns must route them separately.
 */
export function isUtilityRequest(body: string) {
  return /to-do description|Title this (?:coding-agent session|side chat)|Choose up to three labels|Describe this coding-agent session|Name a Git worktree|Rewrite the supplied JSON/.test(
    body,
  );
}

/**
 * With a utility model, Cake ranks the open to-dos of each project soon after it starts. Servers
 * that count or script assistant turns must answer it separately.
 */
export const isRankingRequest = (body: string) =>
  body.includes("You decide which open to-dos of a software project");

export interface FixtureModelServerOptions {
  /**
   * Handles a main assistant turn. Return a full SSE body to finish it, or `undefined` to keep
   * the turn streaming until `release()` or close. Defaults to keeping every turn streaming.
   */
  readonly assistant?: (body: string, index: number) => string | undefined;
  /** Structured utility output, before the fixture wraps it in the provider SSE shape. */
  readonly postProcessPrompt?: (body: string) => string | Promise<string>;
  readonly dictationCleanup?: (body: string) => string | Promise<string>;
}

function fixtureTurn(body: string, response: ServerResponse, ended: () => void): FixtureTurn {
  const { messages } = JSON.parse(body) as Pick<FixtureTurn, "messages">;
  let calls = 0;
  const write = (delta: object) => {
    response.write(fixtureChunk(delta));
    return turn;
  };
  const turn: FixtureTurn = {
    messages,
    think: (text) => write({ reasoning_content: text }),
    say: (text) => write({ content: text }),
    call: (name, input) => {
      const index = calls++;
      return write({
        tool_calls: [
          {
            index,
            id: `call-${messages.length}-${index}`,
            type: "function",
            function: { name, arguments: JSON.stringify(input) },
          },
        ],
      });
    },
    end: () => {
      ended();
      response.end(fixtureChunk({}, calls ? "tool_calls" : "stop") + "data: [DONE]\n\n");
    },
  };
  return turn;
}

/** One assistant turn that the test answers piece by piece. */
export interface FixtureTurn {
  /** What Cake sent, oldest message first. */
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  think(text: string): FixtureTurn;
  say(text: string): FixtureTurn;
  call(tool: string, input: object): FixtureTurn;
  end(): void;
}

/**
 * Local model server for Sessions that really start. New Sessions also send utility requests
 * that a catch-all handler would mistake for the assistant turn, so those are answered
 * separately: descriptions, labels and worktree names get neutral replies, titles echo the
 * first request.
 */
export async function startFixtureModelServer(options: FixtureModelServerOptions = {}) {
  const held = new Set<ServerResponse>();
  const heldAssistant: ServerResponse[] = [];
  const assistantRequests: string[] = [];
  const turns: FixtureTurn[] = [];
  const turnWaiters: ((turn: FixtureTurn) => void)[] = [];
  /** Observable request lifecycle, for assertions about what the backend actually did. */
  const events: string[] = [];
  const server = createServer(async (request, response) => {
    if (request.method === "GET") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ object: "list", data: [{ id: "fixture-model", object: "model" }] }),
      );
      return;
    }
    let body = "";
    for await (const data of request) body += data;
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (options.postProcessPrompt && body.includes("prompt property is data")) {
      response.end(fixtureTextReply(await options.postProcessPrompt(body)));
      return;
    }
    if (options.dictationCleanup && body.includes("transcript property is data")) {
      const reply = await options.dictationCleanup(body);
      response.end(fixtureTextReply(reply));
      return;
    }
    if (body.includes("to-do description") || body.includes("Describe this coding-agent session")) {
      response.end(fixtureTextReply("Fixture description."));
      return;
    }
    if (body.includes("Choose up to three labels")) {
      response.end(fixtureTextReply("[]"));
      return;
    }
    const firstMessage = /<first_user_message>\n([\s\S]*?)\n<\/first_user_message>/.exec(
      JSON.stringify(JSON.parse(body)).replaceAll("\\n", "\n"),
    )?.[1];
    if (body.includes("Title this") && firstMessage) {
      // Echo the user's request so typed and seeded titles remain stable and predictable.
      response.end(fixtureTextReply(firstMessage));
      return;
    }
    if (body.includes("Name a Git worktree")) {
      response.end(fixtureTextReply("fixture-isolated-work"));
      return;
    }
    if (isUtilityRequest(body)) {
      // Unhandled utility requests must not be counted as assistant turns.
      held.add(response);
      response.on("close", () => held.delete(response));
      return;
    }
    assistantRequests.push(body);
    events.push(`assistant ${assistantRequests.length}`);
    const reply = options.assistant?.(body, assistantRequests.length - 1);
    if (reply !== undefined) {
      response.end(reply);
      return;
    }
    held.add(response);
    heldAssistant.push(response);
    response.on("close", () => {
      if (held.delete(response)) events.push(`aborted assistant ${assistantRequests.length}`);
    });
    response.write(fixtureChunk({ role: "assistant", content: "" }));
    const turn = fixtureTurn(body, response, () => held.delete(response));
    const waiter = turnWaiters.shift();
    if (waiter) waiter(turn);
    else turns.push(turn);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP server");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    origin: `http://127.0.0.1:${address.port}`,
    assistantRequests,
    events,
    /** The oldest held assistant turn that no earlier call returned, once Cake has asked for it. */
    async nextTurn(timeoutMs = 10_000): Promise<FixtureTurn> {
      const waiting = turns.shift();
      if (waiting) return waiting;
      return new Promise((resolve, reject) => {
        const settle = (turn: FixtureTurn) => {
          clearTimeout(timer);
          resolve(turn);
        };
        const timer = setTimeout(() => {
          turnWaiters.splice(turnWaiters.indexOf(settle), 1);
          reject(new Error(`Cake sent the model no message within ${timeoutMs} ms`));
        }, timeoutMs);
        turnWaiters.push(settle);
      });
    },
    /** Streams more assistant text into the latest held assistant turn. */
    write(text: string) {
      const response = heldAssistant.findLast((candidate) => held.has(candidate));
      if (!response) throw new Error("No held assistant turn");
      response.write(fixtureChunk({ content: text }));
    },
    /** Ends every held streaming response. */
    release() {
      for (const response of held) response.end(fixtureChunk({}, "stop") + "data: [DONE]\n\n");
      held.clear();
    },
    async close() {
      for (const response of held) response.destroy();
      held.clear();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Seeded chats open with this model, which they never ask for anything. */
export async function seedIdleModel(cakeHome: string) {
  await writeFixtureModels(cakeHome, { baseUrl: "http://127.0.0.1:1" });
  await mkdir(join(cakeHome, "state"), { recursive: true });
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      version: 7,
      data: { ...defaultApplicationState(), ...fixtureDefaultPreset() },
    }),
  );
}
