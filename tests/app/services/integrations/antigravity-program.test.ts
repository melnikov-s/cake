import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import antigravity from "../../../../src/services/integrations/builtin/antigravity/adapter";
import { builtinIntegrations } from "../../../../src/services/integrations/builtin/builtinIntegrations";
import {
  accountLabel,
  minimumVersion,
} from "../../../../src/services/integrations/builtin/antigravity/program";
import { installFakeAgy } from "../../../helpers/fakeAgy";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cake-agy-"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

const catalog = (env: NodeJS.ProcessEnv, refresh = false) =>
  antigravity(env).models!.catalog({ refresh });

describe("Antigravity CLI on this computer", () => {
  it("reports the signed-in plan, models, per-model effort levels, and cleans up its probe session", async () => {
    const fake = installFakeAgy(root);
    const result = await catalog({ HOME: root, ...fake.env });
    expect(result).toMatchObject({
      providers: [
        {
          id: "antigravity",
          name: "Antigravity",
          authenticated: true,
          authLabel: "Google AI Pro · ada@example.com",
        },
      ],
      models: [
        {
          id: "default",
          name: "Default (Gemini Neon)",
          reasoning: true,
          input: ["text", "image"],
          options: [{ id: "effort", type: "select", choices: ["low", "medium", "high", "xhigh"] }],
        },
        {
          id: "gemini-4-neon",
          name: "Gemini Neon",
          reasoning: true,
          options: [{ id: "effort", type: "select", choices: ["low", "medium", "high", "xhigh"] }],
        },
        {
          id: "gemini-4-carbon",
          name: "Gemini Carbon",
          reasoning: true,
          options: [{ id: "effort", type: "select", choices: ["low", "medium", "high"] }],
        },
        {
          id: "gemini-pro-orchestrator-neon",
          name: "Orchestrator (Neon)",
          reasoning: false,
        },
      ],
      defaults: { provider: "antigravity", modelId: "default" },
    });
    // Orchestrator has no thinking levels, so it carries no effort option.
    expect(result.models.at(-1)?.options).toBeUndefined();
    // Disposable probe session was deleted and no prompt was sent.
    expect(fake.log().filter(({ event }) => event === "prompt")).toEqual([]);
    expect(fake.log().some(({ event }) => event === "session/delete")).toBe(true);
    const conversationsDir = join(fake.geminiHome, "antigravity-cli", "conversations");
    expect(readdirSync(conversationsDir)).toEqual([]);
    await fake.ended();
  });

  it("finds agy on PATH or ~/.local/bin, and says when it is missing", async () => {
    const fake = installFakeAgy(root);
    const { CAKE_ANTIGRAVITY_EXECUTABLE: _, ...env } = fake.env;
    const directory = join(fake.executable, "..");
    await expect(
      catalog({ ...env, HOME: root, PATH: `/nowhere:${directory}` }),
    ).resolves.toBeTruthy();

    const home = join(root, "home");
    const missing = { ...env, HOME: home, PATH: "/nowhere" };
    await expect(catalog(missing)).rejects.toThrow(
      "Antigravity CLI isn’t installed, or Cake can’t find it.",
    );
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    writeFileSync(join(home, ".local/bin/agy"), `#!/bin/sh\nexec "${fake.executable}" "$@"\n`);
    chmodSync(join(home, ".local/bin/agy"), 0o755);
    await expect(catalog(missing)).resolves.toBeTruthy();
    await expect(
      catalog({ ...env, HOME: home, CAKE_ANTIGRAVITY_EXECUTABLE: join(root, "absent") }),
    ).rejects.toThrow("isn’t installed");
    await fake.ended();
  });

  it("cannot reach a real agy when a test does not name the fake", async () => {
    await expect(antigravity().models!.catalog()).rejects.toThrow("isn’t installed");
  });

  it("refuses versions older than 1.5.1, whether from --version or handshake", async () => {
    const fake = installFakeAgy(root, { version: "1.4.9" });
    await expect(catalog({ HOME: root, ...fake.env })).rejects.toThrow(
      `Antigravity CLI 1.4.9 is too old. Cake needs ${minimumVersion} or later. Run agy update in Terminal`,
    );
    expect(fake.log().map(({ event }) => event)).toEqual(["version"]);

    fake.set({ version: "1.6.4", handshakeVersion: "agy_acp_server_1.5.0" });
    await expect(catalog({ HOME: root, ...fake.env })).rejects.toThrow("is too old");
    await fake.ended();
  });

  it("says when it is signed out, strips ambient API keys, and notices sign-in without a restart", async () => {
    const fake = installFakeAgy(root, { signedIn: false });
    const { models } = antigravity({ HOME: root, ...fake.env });
    await expect(models!.catalog()).rejects.toThrow(
      "Antigravity is signed out. Run agy login in Terminal, then try again.",
    );
    fake.set({ signedIn: true });
    await expect(models!.catalog()).resolves.toBeTruthy();

    // Ambient API keys are stripped and explained if signed out.
    fake.set({ signedIn: false });
    await expect(
      catalog({ HOME: root, ...fake.env, GEMINI_API_KEY: "secret-key" }),
    ).rejects.toThrow("Cake doesn’t use the GEMINI_API_KEY or GOOGLE_API_KEY");
    expect(
      fake.log().every(({ geminiApiKey }) => geminiApiKey === null || geminiApiKey === undefined),
    ).toBe(true);

    // Auth URL printed to stdout is caught as signed-out rather than hanging.
    fake.set({ authUrlOnStdout: true });
    await expect(catalog({ HOME: root, ...fake.env })).rejects.toThrow("Antigravity is signed out");
    await fake.ended();
  });

  it("passes on stderr when agy cannot start", async () => {
    const fake = installFakeAgy(root, { broken: "Account access restricted" });
    await expect(catalog({ HOME: root, ...fake.env })).rejects.toThrow(
      "Antigravity CLI could not start. It said: Account access restricted",
    );
    await fake.ended();
  });

  it("refuses a model or effort level that it does not offer", async () => {
    const fake = installFakeAgy(root);
    const { models } = antigravity({ HOME: root, ...fake.env });
    const validate = (modelId: string, effort?: string) =>
      models!.validate!({
        provider: "antigravity",
        modelId,
        ...(effort ? { options: { effort } } : {}),
      });
    await expect(validate("default", "xhigh")).resolves.toBeUndefined();
    await expect(validate("gemini-4-carbon", "xhigh")).rejects.toThrow(
      "Gemini Carbon doesn’t support that effort level",
    );
    await expect(validate("gemini-pro-orchestrator-neon", "low")).rejects.toThrow(
      "Orchestrator (Neon) doesn’t support that effort level",
    );
    await expect(validate("unknown-model")).rejects.toThrow(
      "Antigravity doesn’t offer unknown-model",
    );
    await fake.ended();
  });

  it("reads a finished session while Antigravity is off or missing, without starting agy", async () => {
    const fake = installFakeAgy(root);
    const env = { HOME: root, ...fake.env };
    const dataDir = join(root, "data");
    const running = antigravity(env);
    await running.initialize!({ dataDir });
    const initialRef = await running.create!({
      sessionId: "50000000-0000-4000-8000-00000000000b",
      workingDirectory: root,
    });
    let currentRef = initialRef;
    const settled = Promise.withResolvers<void>();
    const session = await running.open({
      sessionId: "50000000-0000-4000-8000-00000000000b",
      integrationId: "cake.antigravity",
      nativeRef: initialRef,
      dataDir,
      workingDirectory: root,
      host: { resources: async () => ({ instructions: "Be brief." }) },
      emit: (event) => event.type === "settled" && settled.resolve(),
      replaceNativeRef: async (next) => {
        currentRef = next;
      },
    });
    await session.submit({ turnId: "t1", text: "Fix the greeting", delivery: "prompt" });
    await settled.promise;
    await session.close();
    await fake.ended();
    expect(currentRef).not.toBe(initialRef);
    const starts = fake.log().length;

    for (const [name, value] of Object.entries({ ...env, CAKE_ANTIGRAVITY_EXECUTABLE: "/nowhere" }))
      vi.stubEnv(name, value);
    const entry = builtinIntegrations.find((builtin) => builtin.id === "cake.antigravity");
    const history = await entry!.readHistory!(dataDir);
    const binding = {
      sessionId: "50000000-0000-4000-8000-00000000000b",
      integrationId: "cake.antigravity",
      nativeRef: currentRef,
    };
    const shown = await history.inspect(binding, root);
    expect(shown?.parts?.some((p) => p.kind === "text" && p.text.includes("**Hello**"))).toBe(true);
    expect(shown?.usage?.tokens.total).toBe(190);
    expect(fake.log()).toHaveLength(starts);

    // An unknown ID typed into Attach Session is refused.
    expect(
      await history.inspect({ ...binding, sessionId: "other", nativeRef: "../bad" }, root),
    ).toBeUndefined();
  });

  it("formats account labels", () => {
    expect(accountLabel("Google AI Pro", "ada@example.com")).toBe(
      "Google AI Pro · ada@example.com",
    );
    expect(accountLabel("Google AI Pro")).toBe("Google AI Pro");
    expect(accountLabel(undefined, "ada@example.com")).toBe("ada@example.com");
    expect(accountLabel()).toBeUndefined();
  });
});
