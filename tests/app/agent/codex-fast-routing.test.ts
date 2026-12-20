import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { createProjectSessionRuntime } from "../../../src/layers/CakeOperations";
import { PiModels } from "../../../src/services/pi/PiModels";
import { makePiModelsLive } from "../../../src/services/pi/live/PiModelsLive";

it("routes project and utility Codex requests at the WebSocket handshake, reconnecting only on hint changes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-fast-codex-"));
  const agentDir = join(directory, "agent");
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  const selection = {
    provider: "openai-codex",
    modelId: "gpt-6.3-astra",
    thinkingLevel: "low",
    fastMode: true,
  } as const;
  const claims = btoa(
    JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } }),
  );
  await mkdir(agentDir);
  await writeFile(
    join(agentDir, "auth.json"),
    JSON.stringify({
      [selection.provider]: {
        type: "oauth",
        access: `fixture.${claims}.fixture`,
        refresh: "fixture",
        expires: Date.now() + 3_600_000,
        accountId: "fixture",
      },
    }),
  );
  const handshakes: Headers[] = [];
  const frames: Array<{ service_tier?: string; prompt_cache_key?: string }> = [];
  class Socket extends EventTarget {
    readyState = 1;
    constructor(url: string, options: { headers: Record<string, string> }) {
      super();
      expect(url).toBe("wss://chatgpt.com/backend-api/codex/responses");
      handshakes.push(new Headers(options.headers));
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }
    close() {
      this.readyState = 3;
    }
    send(data: string) {
      frames.push(JSON.parse(data));
      queueMicrotask(() => {
        const events = [
          {
            type: "response.output_item.done",
            output_index: 0,
            item: { type: "message", id: "msg", content: [{ type: "output_text", text: "Hi" }] },
          },
          {
            type: "response.completed",
            response: {
              status: "completed",
              service_tier: frames.at(-1)?.service_tier ?? "default",
            },
          },
        ];
        for (const event of events)
          this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
      });
    }
  }
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected HTTP fallback")));
  try {
    const session = await createProjectSessionRuntime({
      cwd: directory,
      agentDir,
      sessionDir: join(directory, "sessions"),
      newSession: true,
      initialConfiguration: { ...selection, fastMode: false },
      requestUi: async () => undefined,
      onEvent: () => undefined,
    });
    try {
      for (const fastMode of [false, true, true, false]) {
        await session.applyConfiguration({ ...selection, fastMode });
        await session.prompt("Hello", "prompt", []);
      }
      expect(new Set(frames.map((frame) => frame.prompt_cache_key))).toEqual(
        new Set([session.sessionId]),
      );
    } finally {
      await session.dispose();
    }
    const reply = await Effect.runPromise(
      Effect.gen(function* () {
        const models = yield* PiModels;
        return yield* models.complete({
          selection,
          instructions: "Reply briefly",
          context: "Hello",
          maximumOutputCharacters: 80,
          timeoutMs: 15_000,
        });
      }).pipe(Effect.provide(makePiModelsLive(agentDir))),
    );
    expect(reply).toBe("Hi");
    expect(frames.map((frame) => frame.service_tier)).toEqual([
      undefined,
      "priority",
      "priority",
      undefined,
      "priority",
    ]);
    const hint = "model=gpt-6.3-astra;tier=priority";
    expect(handshakes.map((headers) => headers.get("x-codex-routing-hint"))).toEqual([
      null,
      hint,
      null,
      hint,
    ]);
    for (const headers of handshakes) expect(headers.get("chatgpt-account-id")).toBe("fixture");
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});
