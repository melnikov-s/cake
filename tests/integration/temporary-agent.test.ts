import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { TemporaryAgentTask } from "../../src/contracts/pi/temporary-agent";
import { temporaryAgentRunner } from "../../src/services/pi/runtime/temporary-agent";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface ModelRequest {
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
}

/** An agent directory with instructions of the user's own, and a model that calls `answer`. */
async function fixture(respond: (response: ServerResponse) => void) {
  const root = await mkdtemp(join(tmpdir(), "cake-temporary-agent-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const requests: ModelRequest[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    requests.push(JSON.parse(body));
    respond(response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanups.push(
    () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(done);
      }),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  const agentDir = join(root, "pi");
  const cwd = join(root, "project");
  await mkdir(agentDir);
  await mkdir(cwd);
  await writeFile(join(agentDir, "APPEND_SYSTEM.md"), "Private instructions");
  await writeFile(join(agentDir, "AGENTS.md"), "Private instructions");
  await writeFile(join(cwd, "AGENTS.md"), "Private instructions");
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        fixture: {
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          apiKey: "fixture",
          api: "openai-completions",
          models: [{ id: "small", contextWindow: 100_000, maxTokens: 1_000 }],
        },
      },
    }),
  );
  const files = async () => (await readdir(root, { recursive: true })).toSorted();
  return { requests, files, run: temporaryAgentRunner({ cwd, agentDir }) };
}

const callAnswer = (response: ServerResponse) => {
  const frame = (delta: object, finish_reason: string | null) =>
    `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 0, model: "small", choices: [{ index: 0, delta, finish_reason }], usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } })}\n\n`;
  const call = {
    index: 0,
    id: "call-1",
    type: "function",
    function: { name: "answer", arguments: '{"text":"16 px"}' },
  };
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(`${frame({ tool_calls: [call] }, null)}${frame({}, "tool_calls")}data: [DONE]\n\n`);
};

const task = (extra: Partial<TemporaryAgentTask> = {}): TemporaryAgentTask => ({
  selection: { provider: "fixture", modelId: "small", thinkingLevel: "off", fastMode: false },
  systemPrompt: "Find the answer.",
  prompt: "How large are icons?",
  tools: [
    {
      name: "answer",
      description: "Hand in the answer",
      parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      execute: async () => ({ text: "Accepted.", done: true }),
    },
  ],
  signal: new AbortController().signal,
  ...extra,
});

it("offers only the given tools and instructions, ends with the answer and saves nothing", async () => {
  const { requests, files, run } = await fixture(callAnswer);
  const before = await files();
  const inputs: unknown[] = [];
  const [tool] = task().tools;
  if (!tool) throw new Error("No tool");
  const result = await run(
    task({
      tools: [
        {
          ...tool,
          execute: async (input) => {
            inputs.push(input);
            return { text: "Accepted.", done: true };
          },
        },
      ],
    }),
  );
  expect(result).toMatchObject({ text: "", tokens: 25 });
  expect(result).not.toHaveProperty("error");
  expect(inputs).toEqual([{ text: "16 px" }]);
  // The answer ends the work: the model is not asked again.
  expect(requests).toHaveLength(1);
  expect(requests[0]?.tools?.map((tool) => tool.function.name)).toEqual(["answer"]);
  const sent = JSON.stringify(requests[0]?.messages);
  expect(sent).toContain("Find the answer.");
  expect(sent).not.toContain("Private instructions");
  // Pi's own files for sign-ins and models, and no session.
  const added = (await files()).filter((file) => !before.includes(file));
  expect(added).toEqual(["pi/auth.json", "pi/models-store.json"]);
});

it("stops when it is cancelled", async () => {
  const cancel = new AbortController();
  const { requests, run } = await fixture(() => cancel.abort());
  expect(await run(task({ signal: cancel.signal }))).toMatchObject({ error: "Request aborted" });
  expect(requests).toHaveLength(1);
});

it("returns what the model says when it ends without a tool", async () => {
  const { run } = await fixture((response) => {
    const frame = (delta: object, finish_reason: string | null) =>
      `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 0, model: "small", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      `${frame({ content: "They are 16 px." }, null)}${frame({}, "stop")}data: [DONE]\n\n`,
    );
  });
  expect(await run(task())).toMatchObject({ text: "They are 16 px." });
});
