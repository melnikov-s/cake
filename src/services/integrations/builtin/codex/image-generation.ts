import { Option, Schema } from "effect";
import type { IntegrationImage, IntegrationImages, Json } from "../../../../integration-sdk";
import { generatedImage, hydrateImage } from "./images";
import { provider, signedIn } from "./models";
import { Item, Notice } from "./protocol";
import { startCodex, type CodexServer, type Handlers } from "../../codex-server";

/**
 * Codex can't start a thread with nothing but image generation: `isolatedDynamicTools`, which
 * widget builders use, removes that as well. So the thread has no environment, without which
 * commands and file changes fail, and these switches take away what else it would offer.
 */
const imagesOnly = {
  web_search: "disabled",
  project_doc_max_bytes: 0,
  notify: [],
  agents: { enabled: false },
  skills: { include_instructions: false, bundled: { enabled: false } },
  include_permissions_instructions: false,
  include_environment_context: false,
  include_apps_instructions: false,
  features: {
    image_generation: true,
    shell_tool: false,
    unified_exec: false,
    view_image: false,
    apps: false,
    plugins: false,
    hooks: false,
    goals: false,
    memories: false,
    multi_agent: false,
    multi_agent_v2: false,
    browser_use: false,
    computer_use: false,
    sleep_tool: false,
    tool_suggest: false,
    shell_snapshot: false,
    standalone_web_search: false,
  },
};
const instructions =
  "You make one image. Call the image generation tool exactly once, with the user's whole message as the prompt, word for word. Never call it a second time, also not after an error. Use no other tool and ask nothing. If you can't make the image, say why in one sentence.";

/** What a run that only makes an image can report. Anything else means that Codex did more. */
const expectedItems = new Set(["userMessage", "reasoning", "agentMessage", "imageGeneration"]);

const Config = Schema.Struct({
  config: Schema.Struct({
    mcp_servers: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
  }),
});
const Thread = Schema.Struct({
  thread: Schema.Struct({ id: Schema.NonEmptyString, ephemeral: Schema.Boolean }),
  modelProvider: Schema.String,
  sandbox: Schema.Struct({ type: Schema.String }),
});
const AnyItem = Schema.Struct({ type: Schema.String });
/** What Codex tells the model about a failed image. Clients get it only as a raw item. */
const ToolOutput = Schema.Struct({
  type: Schema.Literals(["function_call_output", "custom_tool_call_output"]),
  output: Schema.Unknown,
});

const limitReached = (resetsAt?: number | null) =>
  new Error(
    `Your Codex plan has reached its limit for now.${
      resetsAt ? ` It resets at ${new Date(resetsAt * 1000).toISOString()}.` : ""
    }`,
  );
/** Never repeats the answer itself, which can name the account. */
const whyNoImage = (answer: string) => {
  const status = /\bhttp (\d{3})\b/.exec(answer)?.[1];
  if (status === "429" || answer.includes("usage_limit")) return limitReached();
  if (status === "400" || /moderation|safety system|content.policy/i.test(answer))
    return new Error("OpenAI refused this request, usually because of what the prompt asks for.");
  if (status === "401" || status === "403")
    return new Error("OpenAI did not accept Codex’s sign-in for image generation.");
  return new Error(`Codex could not make the image${status ? ` (HTTP ${status})` : ""}.`);
};

/** Follows the one turn to its image. Settles at the first result, so that nothing is tried twice. */
function watchTurn() {
  const result = Promise.withResolvers<Extract<Item, { type: "imageGeneration" }>>();
  // It can fail before anyone waits for it.
  result.promise.catch(() => undefined);
  let failed = false;
  let said = "";
  const onItem = (type: string | undefined, raw: Item | undefined, done: boolean) => {
    if (type && !expectedItems.has(type))
      return result.reject(
        new Error("Codex tried to do more than make an image, so Cake stopped it."),
      );
    if (!raw) return;
    if (raw.type === "agentMessage" && done) said = raw.text.trim();
    if (raw.type !== "imageGeneration") return;
    if (!done) {
      if (failed) result.reject(whyNoImage(""));
    } else if (raw.status === "completed" && !raw.failure) result.resolve(raw);
    else if (raw.failure?.type === "usageLimitExceeded")
      result.reject(limitReached(raw.failure.resetsAt));
    // The reason follows in the tool's answer to the model.
    else failed = true;
  };
  return {
    image: result.promise,
    exited: (error: Error) => result.reject(error),
    notice(method: string, params: Json) {
      const value = Option.getOrUndefined(Schema.decodeUnknownOption(Notice)(params));
      if (!value) return;
      if (method === "item/started" || method === "item/completed")
        onItem(
          Option.getOrUndefined(Schema.decodeUnknownOption(AnyItem)(value.item))?.type,
          Schema.is(Item)(value.item) ? value.item : undefined,
          method === "item/completed",
        );
      else if (method === "rawResponseItem/completed" && failed) {
        if (Schema.is(ToolOutput)(value.item))
          result.reject(whyNoImage(JSON.stringify(value.item.output)));
      } else if (method === "turn/completed" && value.turn) {
        const { error } = value.turn;
        if (failed) result.reject(whyNoImage(""));
        else if (error?.codexErrorInfo === "usageLimitExceeded") result.reject(limitReached());
        else if (error || !said) result.reject(new Error("Codex ended without making an image."));
        else result.reject(new Error(`Codex made no image and answered: ${said.slice(0, 500)}`));
      }
    },
  };
}

async function subscribed(codex: CodexServer) {
  const { type } = await signedIn(codex);
  if (type !== "chatgpt")
    throw new Error(
      "Codex isn’t signed in with ChatGPT. Cake makes images only on a ChatGPT plan, because an API key is billed for each image.",
    );
}

/** Refuses whatever would make the prompt go elsewhere, cost extra or give Codex more to work with. */
async function startThread(codex: CodexServer, directory: string) {
  await subscribed(codex);
  const { config } = await codex.request("config/read", Config, {
    cwd: directory,
    excludeOrigins: true,
  });
  const servers = Object.keys(config.mcp_servers ?? {});
  const { thread, modelProvider, sandbox } = await codex.request("thread/start", Thread, {
    cwd: directory,
    ephemeral: true,
    environments: [],
    approvalPolicy: "never",
    sandbox: "read-only",
    baseInstructions: instructions,
    developerInstructions: instructions,
    experimentalRawEvents: true,
    config: {
      ...imagesOnly,
      mcp_servers: Object.fromEntries(servers.map((name) => [name, { enabled: false }])),
    },
  });
  if (!thread.ephemeral || sandbox.type !== "readOnly")
    throw new Error("This version of Codex can’t limit itself to making an image.");
  if (modelProvider !== "openai")
    throw new Error("Codex is set to another model provider than OpenAI, which can’t make images.");
  return thread.id;
}

const model = {
  provider,
  id: "image-generation",
  name: "Codex image generation",
  terms: "Prompts go to OpenAI, and each image uses your ChatGPT plan.",
};

const withCodex = async <A>(
  env: NodeJS.ProcessEnv,
  directory: string,
  signal: AbortSignal,
  session: Handlers,
  use: (codex: CodexServer) => Promise<A>,
) => {
  const codex = await startCodex(env, signal, { cwd: directory, session });
  try {
    return await use(codex);
  } finally {
    await codex.close();
  }
};

/** The program ends with the image. Its thread is never saved. */
const generate = (
  env: NodeJS.ProcessEnv,
  directory: string,
  prompt: string,
  signal: AbortSignal,
): Promise<IntegrationImage> => {
  const turn = watchTurn();
  return withCodex(env, directory, signal, turn, async (codex) => {
    const threadId = await startThread(codex, directory);
    const started = await codex.request(
      "turn/start",
      Schema.Struct({ turn: Schema.Struct({ id: Schema.String }) }),
      { threadId, input: [{ type: "text", text: prompt }], effort: "low" },
    );
    const item = await hydrateImage(env, codex, threadId, started.turn.id, await turn.image);
    const image = item.type === "imageGeneration" ? generatedImage(item) : undefined;
    if (!image || item.type !== "imageGeneration")
      throw new Error("Codex made an image but did not return one that Cake can read.");
    return {
      ...image,
      ...(item.revisedPrompt && item.revisedPrompt !== prompt
        ? { revisedPrompt: item.revisedPrompt }
        : null),
    };
  });
};

/** `directory` is only where Codex starts. It must be outside every project. */
export const codexImages = (
  env: NodeJS.ProcessEnv,
  directory: () => string,
): IntegrationImages => ({
  async list(request) {
    const signal = request?.signal ?? new AbortController().signal;
    try {
      await withCodex(env, directory(), signal, {}, subscribed);
      return [model];
    } catch (error) {
      return [{ ...model, unavailable: error instanceof Error ? error.message : String(error) }];
    }
  },
  generate: ({ prompt, signal }) => generate(env, directory(), prompt, signal),
});
