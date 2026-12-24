import { zstdDecompressSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { Option, Schema } from "effect";
import { createModels, createProvider, normalizeContext, type Model } from "@earendil-works/pi-ai";
import { stream, streamSimple } from "@earendil-works/pi-ai/api/anthropic-messages";
import * as codexResponses from "@earendil-works/pi-ai/api/openai-codex-responses";
import {
  ANTHROPIC_FAST_MODE_BETA,
  FastModePayload,
  OPENAI_FAST_MODE_SERVICE_TIER,
  applyFastModePayload,
  observeFastModeResponse,
  decodeFastModeResponseEvent,
  servedFastModeSpeed,
  supportsFastMode,
} from "../../../src/services/pi/fast-mode";
import { createCodexFastRouting } from "../../../src/services/pi/codex-fast-routing";
import { createCakeSessionRuntimeConfigurationState } from "../../../src/services/pi/runtime/cake-session-runtime-configuration";
import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";

describe.each(["openai", "openai-codex", "openai-1m"])("%s Fast mode", (provider) => {
  it.each([
    "gpt-5.4",
    "gpt-5.5",
    "gpt-5.6-luna",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-6-astra",
    "gpt-6-luna",
    "gpt-6-sol",
    "gpt-6.1-sol",
    "gpt-6.2-sol",
  ])("exposes Fast for %s", (id) => {
    expect(supportsFastMode({ provider, id })).toBe(true);
  });

  it.each(["gpt-5.4-mini", "gpt-5.3-codex-spark", "gpt-6.2-luna"])(
    "does not infer Fast support for %s",
    (id) => {
      expect(supportsFastMode({ provider, id })).toBe(false);
    },
  );

  it.each(["gpt-6.1-sol", "gpt-6-astra"])(
    "requests Fast rather than Ultrafast for %s only when enabled",
    (id) => {
      const model = { provider, id };
      const payload = { model: id, stream: true, prompt_cache_key: "session" };
      expect(applyFastModePayload(payload, model, true)).toEqual({
        ...payload,
        service_tier: OPENAI_FAST_MODE_SERVICE_TIER,
      });
      expect(payload).not.toHaveProperty("service_tier");
      expect(applyFastModePayload(payload, model, false)).toBe(payload);
    },
  );

  it("leaves unsupported model requests unchanged", () => {
    const payload = { model: "gpt-5.4-mini", service_tier: "default" };
    expect(applyFastModePayload(payload, { provider, id: "gpt-5.4-mini" }, true)).toBe(payload);
  });
});

describe.each(["anthropic", "anthropic-1m", "anthropic-250k-prefer-using-this-one"])(
  "%s Fast mode",
  (provider) => {
    it.each(["claude-opus-4-8", "claude-opus-5", "claude-opus-5-5", "claude-opus-5-6"])(
      "exposes Fast for %s",
      (id) => {
        expect(supportsFastMode({ provider, id })).toBe(true);
      },
    );

    it.each(["claude-opus-4-6", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-1"])(
      "does not offer Fast for %s",
      (id) => {
        expect(supportsFastMode({ provider, id })).toBe(false);
      },
    );

    it.each(["claude-opus-5-5", "claude-opus-5-6"])(
      "requests speed fast for %s with the beta appended to Pi's betas only when enabled",
      (id) => {
        const model = { provider, id };
        const payload = { model: id, stream: true, betas: ["fine-grained-tool-streaming"] };
        expect(applyFastModePayload(payload, model, true)).toEqual({
          ...payload,
          speed: "fast",
          betas: ["fine-grained-tool-streaming", ANTHROPIC_FAST_MODE_BETA],
        });
        expect(payload).not.toHaveProperty("speed");
        expect(applyFastModePayload(payload, model, false)).toBe(payload);
      },
    );

    it("adds the beta when Pi sent none and never duplicates it", () => {
      const model = { provider, id: "claude-opus-5" };
      expect(applyFastModePayload({ model: model.id }, model, true)).toMatchObject({
        betas: [ANTHROPIC_FAST_MODE_BETA],
      });
      expect(
        applyFastModePayload({ model: model.id, betas: [ANTHROPIC_FAST_MODE_BETA] }, model, true)
          .betas,
      ).toEqual([ANTHROPIC_FAST_MODE_BETA]);
    });
  },
);

it.each([
  { provider: "openrouter", id: "gpt-6.1-sol" },
  { provider: "openrouter", id: "gpt-6.2-sol" },
  { provider: "openai", id: "gpt-6.3-astra" },
  { provider: "openai-1m", id: "gpt-6.3-astra" },
  { provider: "openrouter", id: "gpt-6.3-astra" },
  { provider: "openai-flex", id: "gpt-6.3-astra" },
  { provider: "github-copilot", id: "gpt-6-luna" },
  { provider: "openai-flex", id: "gpt-5.5" },
  { provider: "anthropic-flex", id: "claude-opus-5-5" },
  { provider: "anthropic-flex", id: "claude-opus-5-6" },
  { provider: "github-copilot", id: "claude-opus-5" },
  { provider: "amazon-bedrock", id: "claude-opus-5-5" },
])("does not expose or apply Fast mode for unsupported $provider/$id", (model) => {
  const payload = { model: model.id, stream: true };
  expect(supportsFastMode(model)).toBe(false);
  expect(applyFastModePayload(payload, model, true)).toBe(payload);
});

it("does not expose or apply Fast mode without a model", () => {
  const payload = { model: "gpt-6.1-sol" };
  expect(supportsFastMode(undefined)).toBe(false);
  expect(applyFastModePayload(payload, undefined, true)).toBe(payload);
});

describe("served speed", () => {
  const opus = { provider: "anthropic", id: "claude-opus-5-5" };
  const luna = { provider: "openai-1m", id: "gpt-6-luna" };
  const codex = { provider: "openai-codex", id: "gpt-6.3-astra" };
  const messageStart = (usage: object) => ({
    type: "message_start",
    message: { id: "msg", usage: { input_tokens: 1, output_tokens: 1, ...usage } },
  });
  // Stream callbacks receive raw events; decode them at that boundary as production does.
  const served = (model: { provider: string; id: string }, data: unknown) =>
    Option.match(decodeFastModeResponseEvent(data), {
      onNone: () => undefined,
      onSome: (event) => servedFastModeSpeed(model, event),
    });
  const feed = (observe: ReturnType<typeof observeFastModeResponse>, data: unknown) =>
    Option.map(decodeFastModeResponseEvent(data), observe);
  const completed = (service_tier?: string | null) => ({
    type: "response.completed",
    response: { id: "resp", ...(service_tier === undefined ? {} : { service_tier }) },
  });

  it.each(["claude-opus-5-5", "claude-opus-5-6"])(
    "reads Anthropic usage.speed from message_start for %s",
    (id) => {
      const model = { ...opus, id };
      expect(served(model, messageStart({ speed: "fast" }))).toBe("fast");
      expect(served(model, messageStart({ speed: "standard" }))).toBe("standard");
      // Vertex/Bedrock fallback strips speed entirely.
      expect(served(model, messageStart({}))).toBe("standard");
      expect(served(model, { type: "content_block_delta" })).toBeUndefined();
    },
  );

  it("ignores events from the other vendor's protocol", () => {
    expect(served(luna, messageStart({}))).toBeUndefined();
    expect(served(opus, completed("default"))).toBeUndefined();
  });

  it("reads the OpenAI service tier from response.completed", () => {
    expect(served(luna, completed("priority"))).toBe("fast");
    expect(served(luna, completed("fast"))).toBe("fast");
    expect(served(luna, completed("default"))).toBe("standard");
    expect(served(luna, completed())).toBeUndefined();
    expect(served(luna, { type: "response.output_text.delta" })).toBeUndefined();
  });

  it("notices an unconfirmed Codex tier once per model across Fast requests", () => {
    const warn = vi.fn();
    for (const tier of ["default", "default", "auto", "unknown"]) {
      expect(served(codex, completed(tier))).toBe("unconfirmed");
      const observe = observeFastModeResponse({ ...codex }, warn);
      feed(observe, completed(tier));
      feed(observe, completed(tier));
    }
    expect(warn.mock.calls).toEqual([
      [
        "[Fast mode] openai-codex/gpt-6.3-astra: Fast mode requested; provider did not confirm the processing tier.",
      ],
    ]);
    feed(observeFastModeResponse({ ...codex, id: "gpt-5.5" }, warn), completed("default"));
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("openai-codex/gpt-5.5"));

    // An earlier notice must never suppress a confirmed fallback.
    for (let i = 0; i < 2; i++) {
      const observe = observeFastModeResponse(codex, warn);
      feed(observe, completed("standard"));
      feed(observe, completed("standard"));
    }
    expect(warn).toHaveBeenCalledTimes(4);
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("served at standard speed"));
  });

  it.each(["flex", "scale", "ultrafast"])(
    "names the explicit Codex %s tier instead of claiming standard speed",
    (tier) => {
      const warn = vi.fn();
      feed(observeFastModeResponse(codex, warn), completed(tier));
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`provider reported the ${tier} tier`),
      );
    },
  );

  it("stays quiet for confirmed Fast, absent and null Codex tiers", () => {
    const warn = vi.fn();
    for (const tier of ["priority", "fast", undefined, null]) {
      expect(served(codex, completed(tier))).toBe(tier ? "fast" : undefined);
      feed(observeFastModeResponse(codex, warn), completed(tier));
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(["openai", "openai-1m"])("still warns on every %s default fallback", (provider) => {
    const warn = vi.fn();
    const model = { ...luna, provider };
    feed(observeFastModeResponse(model, warn), completed("default"));
    feed(observeFastModeResponse(model, warn), completed("default"));
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("served at standard speed"));
  });

  it("warns once when a Fast request falls back silently", () => {
    const warn = vi.fn();
    const observe = observeFastModeResponse(opus, warn);
    feed(observe, { type: "ping" });
    feed(observe, messageStart({}));
    feed(observe, messageStart({}));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("anthropic/claude-opus-5-5");
  });

  it("stays quiet when the provider served Fast", () => {
    const warn = vi.fn();
    const observe = observeFastModeResponse(luna, warn);
    feed(observe, completed("priority"));
    expect(warn).not.toHaveBeenCalled();
  });
});

/** Sends requests as Cake's Pi runtime does, with the Fast mode payload and Codex routing. */
function fastModels(
  runtime: Pick<ReturnType<typeof createModels>, "completeSimple">,
  fastMode: () => boolean,
): Pick<ReturnType<typeof createModels>, "completeSimple"> {
  const routeCodex = createCodexFastRouting();
  return {
    completeSimple: (model, context, options) => {
      const fast = fastMode();
      const observe = observeFastModeResponse(model);
      return runtime.completeSimple(
        model,
        context,
        routeCodex(model, fast, {
          ...options,
          onPayload: (payload) =>
            applyFastModePayload(Schema.decodeUnknownSync(FastModePayload)(payload), model, fast),
          onProviderStreamEvent: (data) => {
            if (fast) Option.map(decodeFastModeResponseEvent(data), observe);
          },
        }),
      );
    },
  };
}

describe("Anthropic Fast mode through Pi's Messages adapter", () => {
  const opus: Model<"anthropic-messages"> = {
    provider: "anthropic",
    api: "anthropic-messages",
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    baseUrl: "https://proxy.shopify.ai/apis/anthropic",
    reasoning: false,
    input: ["text"],
    contextWindow: 200_000,
    maxTokens: 8192,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const runtime = createModels();
  runtime.setProvider(
    createProvider({
      id: opus.provider,
      auth: {
        apiKey: { name: "Fixture", resolve: async () => ({ auth: { apiKey: "AUTH_SECRET" } }) },
      },
      models: [opus],
      api: { stream, streamSimple },
    }),
  );
  const sse = (speed?: string) =>
    new Response(
      [
        {
          type: "message_start",
          message: {
            id: "msg",
            type: "message",
            role: "assistant",
            model: opus.id,
            content: [],
            usage: { input_tokens: 1, output_tokens: 0, ...(speed ? { speed } : {}) },
          },
        },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
        { type: "message_stop" },
      ]
        .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
        .join(""),
      { headers: { "content-type": "text/event-stream" } },
    );

  const send = async (speed: string | undefined) => {
    const requests: Request[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      requests.push(new Request(input, init));
      return sse(speed);
    };
    await fastModels(runtime, () => true).completeSimple(
      opus,
      normalizeContext({ messages: [{ role: "user", content: "Hello", timestamp: 1 }] }),
      { fetch, maxRetries: 0 },
    );
    const request = requests[0]!;
    expect(request.headers.has("x-codex-routing-hint")).toBe(false);
    return { body: JSON.parse(await request.text()), beta: request.headers.get("anthropic-beta") };
  };

  it("sends speed fast and the fast-mode beta header", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { body, beta } = await send("fast");
    expect(body).toMatchObject({ model: "claude-opus-5-5", speed: "fast" });
    expect(body).not.toHaveProperty("betas");
    expect(beta?.split(",")).toContain(ANTHROPIC_FAST_MODE_BETA);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("logs a warning when the proxy serves the request at standard speed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await send(undefined);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("served at standard speed"));
    warn.mockRestore();
  });
});

const codexBackend = "https://chatgpt.com/backend-api";
function codexFixture(id: string, authBaseUrl?: string) {
  const model: Model<"openai-codex-responses"> = {
    provider: "openai-codex",
    api: "openai-codex-responses",
    id,
    name: id,
    baseUrl: codexBackend,
    reasoning: true,
    input: ["text"],
    contextWindow: 200_000,
    maxTokens: 8192,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const claims = btoa(
    JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } }),
  );
  const runtime = createModels();
  runtime.setProvider(
    createProvider({
      id: model.provider,
      auth: {
        apiKey: {
          name: "Fixture",
          resolve: async () => ({
            auth: { apiKey: `fixture.${claims}.fixture`, baseUrl: authBaseUrl },
          }),
        },
      },
      models: [model],
      api: { stream: codexResponses.stream, streamSimple: codexResponses.streamSimple },
    }),
  );
  return { model, runtime };
}

it.each([
  ["gpt-6.2-sol", false],
  ["gpt-6.2-sol", true],
  ["gpt-6.3-astra", false],
  ["gpt-6.3-astra", true],
] as const)("sends the Codex %s request with Fast mode set to %s", async (id, fast) => {
  const { model, runtime } = codexFixture(id);
  expect(supportsFastMode(model)).toBe(true);
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    const event = {
      type: "response.completed",
      response: { status: "completed", service_tier: fast ? "priority" : "default" },
    };
    return new Response(`data: ${JSON.stringify(event)}\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const result = await fastModels(runtime, () => fast).completeSimple(
    model,
    normalizeContext({ messages: [{ role: "user", content: "Hello", timestamp: 1 }] }),
    { fetch, transport: "sse", maxRetries: 0 },
  );
  expect(warn).not.toHaveBeenCalled();
  warn.mockRestore();
  expect(result.stopReason, result.errorMessage).toBe("stop");
  expect(fetch).toHaveBeenCalledTimes(1);
  const request = new Request(...fetch.mock.calls[0]!);
  expect(request.url).toBe(`${codexBackend}/codex/responses`);
  expect(request.headers.get("x-codex-routing-hint")).toBe(
    fast ? `model=${id};tier=priority` : null,
  );
  expect(request.headers.get("authorization")).toMatch(/^Bearer fixture\./);
  expect(request.headers.get("chatgpt-account-id")).toBe("fixture");
  const body = JSON.parse(
    request.headers.get("content-encoding") === "zstd"
      ? zstdDecompressSync(await request.bytes()).toString()
      : await request.text(),
  );
  expect(body).toMatchObject({ model: id, stream: true });
  if (fast) expect(body).toHaveProperty("service_tier", "priority");
  else expect(body).not.toHaveProperty("service_tier");
});

it("isolates concurrent Codex headers, respecting overrides, eligibility and the resolved destination", async () => {
  const { model, runtime } = codexFixture("gpt-6.3-astra");
  let fast = true;
  const models = fastModels(runtime, () => fast);
  const shared = Object.freeze({ "x-trace": "caller" });
  const send = async (
    target = model,
    headers: Record<string, string | null> = {},
    source = models,
  ) => {
    const requests: Request[] = [];
    const result = await source.completeSimple(
      target,
      normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }] }),
      {
        headers,
        transformHeaders: async (merged) =>
          Object.keys(merged).length ? { ...merged, ...shared } : shared,
        transport: "sse",
        maxRetries: 0,
        fetch: async (input, init) => {
          requests.push(new Request(input, init));
          return new Response(
            'data: {"type":"response.completed","response":{"status":"completed","service_tier":"priority"}}\n\n',
            {
              headers: { "content-type": "text/event-stream" },
            },
          );
        },
      },
    );
    expect(result.stopReason, result.errorMessage).toBe("stop");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.headers.get("x-trace")).toBe("caller");
    return requests[0]!.headers.get("x-codex-routing-hint");
  };
  const proxy = codexFixture(model.id, "https://chatgpt.com.example.invalid/backend-api");
  const hinted = send();
  fast = false;
  const standard = send();
  fast = true;
  expect(
    await Promise.all([
      hinted,
      standard,
      send(model, { "X-Codex-Routing-Hint": "custom" }),
      send(model, { "X-Codex-Routing-Hint": null }),
      send(model, { "X-Codex-Guardian": "reviewer" }),
      send({ ...model, id: "gpt-5.4-mini" }),
      send({ ...model, baseUrl: "https://chatgpt.com/other" }),
      send(
        proxy.model,
        {},
        fastModels(proxy.runtime, () => true),
      ),
      send({ ...model, baseUrl: codexBackend + "/codex/responses/" }),
    ]),
  ).toEqual([
    "model=gpt-6.3-astra;tier=priority",
    null,
    "custom",
    null,
    null,
    null,
    null,
    null,
    "model=gpt-6.3-astra;tier=priority",
  ]);
});

describe("session runtime Fast mode extension", () => {
  type Handler = (event: Record<string, unknown>, context: Record<string, unknown>) => unknown;
  const install = (enabled: boolean) => {
    const state = createCakeSessionRuntimeConfigurationState({
      get: () => enabled,
      set: async () => undefined,
    });
    const opus = { provider: "anthropic", id: "claude-opus-5-5" };
    state.attachModel(opus);
    const handlers = new Map<string, Handler>();
    const pi = { on: (name: string, handler: Handler) => handlers.set(name, handler) };
    void (state.fastModeExtension as ExtensionFactory)(pi as unknown as ExtensionAPI);
    return {
      request: (payload: object) =>
        handlers.get("before_provider_request")!({ payload }, { model: opus }),
      streamEvent: (data: unknown) => handlers.get("provider_stream_event")!({ data }, {}),
    };
  };

  it("adds Anthropic Fast fields and warns when the response falls back", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const session = install(true);
    expect(session.request({ model: "claude-opus-5-5" })).toMatchObject({
      speed: "fast",
      betas: [ANTHROPIC_FAST_MODE_BETA],
    });
    session.streamEvent({ type: "message_start", message: { usage: { output_tokens: 1 } } });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("neither modifies nor checks requests while Fast mode is off", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const session = install(false);
    const payload = { model: "claude-opus-5-5" };
    expect(session.request(payload)).toEqual(payload);
    session.streamEvent({ type: "message_start", message: { usage: { output_tokens: 1 } } });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
