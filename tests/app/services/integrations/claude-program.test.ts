import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { builtinIntegrations } from "../../../../src/services/integrations/builtin/builtinIntegrations";
import claude from "../../../../src/services/integrations/builtin/claude/adapter";
import {
  accountLabel,
  billedToPlan,
  isSignedOut,
  minimumVersion,
  startFailure,
} from "../../../../src/services/integrations/builtin/claude/program";
import { installFakeClaude } from "../../../helpers/fakeClaude";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cake-claude-"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  // A closed fake can still be writing its last line.
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

const catalog = (env: NodeJS.ProcessEnv, refresh = false) =>
  claude(env).models!.catalog({ refresh });

describe("Claude Code on this computer", () => {
  it("reports the signed-in account, its models and their effort levels", async () => {
    const fake = installFakeClaude(root);
    expect(await catalog({ HOME: root, ...fake.env })).toMatchObject({
      providers: [{ name: "Claude", authenticated: true, authLabel: "Max plan · ada@example.com" }],
      models: [
        {
          id: "default",
          name: "Default (recommended)",
          input: ["text", "image"],
          options: [{ id: "effort", type: "select", choices: ["low", "medium", "high"] }],
        },
        { id: "opus", name: "Opus" },
        { id: "haiku", name: "Haiku 4.5" },
      ],
      defaults: { modelId: "default" },
    });
    // The check sends no message, saves nothing and does not set off the user's hooks.
    const log = fake.log();
    expect(log.filter(({ event }) => event === "user")).toEqual([]);
    const start = log.find(({ event }) => event === "start");
    expect(start?.args).toEqual(
      expect.arrayContaining(["--no-session-persistence", "--strict-mcp-config"]),
    );
    const managed = start?.args.indexOf("--managed-settings");
    expect(JSON.parse(start?.args[managed + 1])).toEqual({ disableAllHooks: true });
  });

  it("starts through a company's launcher that adds its own settings, and keeps them", async () => {
    const fake = installFakeClaude(root);
    fake.wrap({ modelPicker: { options: [{ model: "company/fast", label: "Company Fast" }] } });
    const { models } = await catalog({ HOME: root, ...fake.env });
    expect(models.map(({ name }) => name)).toContain("Company Fast");
  });

  it("finds it on PATH or where Anthropic installs it, and says when it is missing", async () => {
    const fake = installFakeClaude(root);
    const { CAKE_CLAUDE_EXECUTABLE: _, ...env } = fake.env;
    const directory = join(fake.executable, "..");
    await expect(
      catalog({ ...env, HOME: root, PATH: `/nowhere:${directory}` }),
    ).resolves.toBeTruthy();

    const home = join(root, "home");
    const missing = { ...env, HOME: home, PATH: "/nowhere" };
    await expect(catalog(missing)).rejects.toThrow(
      "Claude Code isn’t installed, or Cake can’t find it. Install it from",
    );
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    writeFileSync(join(home, ".local/bin/claude"), `#!/bin/sh\nexec "${fake.executable}" "$@"\n`);
    chmodSync(join(home, ".local/bin/claude"), 0o755);
    await expect(catalog(missing)).resolves.toBeTruthy();
    // An exact choice is never replaced by another program.
    await expect(
      catalog({ ...env, HOME: home, CAKE_CLAUDE_EXECUTABLE: join(root, "absent") }),
    ).rejects.toThrow("isn’t installed");
  });

  it("cannot be reached from a test that does not name the fake", async () => {
    await expect(claude().models!.catalog()).rejects.toThrow("isn’t installed");
  });

  it("says when it is too old, before it starts a session with it", async () => {
    const fake = installFakeClaude(root, { version: "2.1.99" });
    await expect(catalog({ HOME: root, ...fake.env })).rejects.toThrow(
      `Claude Code 2.1.99 is too old. Cake needs ${minimumVersion} or later. Run claude update in Terminal`,
    );
    expect(fake.log().map(({ event }) => event)).toEqual(["version"]);
  });

  it("says when it is signed out, and notices the sign-in without a restart", async () => {
    const fake = installFakeClaude(root, { signedIn: false });
    const { models } = claude({ HOME: root, ...fake.env });
    const signedOut =
      "Claude Code is signed out. Run claude auth login in Terminal, then try again.";
    await expect(models!.catalog()).rejects.toThrow(new Error(signedOut));
    fake.set({ signedIn: true });
    await expect(models!.catalog()).resolves.toBeTruthy();

    // A key in the environment would have been used, so its owner is told why it was not.
    fake.set({ signedIn: false });
    await expect(
      catalog({ HOME: root, ...fake.env, ANTHROPIC_API_KEY: "sk-secret" }),
    ).rejects.toThrow("Cake doesn’t use the ANTHROPIC_API_KEY in your environment");
    expect(fake.log().every(({ apiKey }) => apiKey === undefined || apiKey === null)).toBe(true);
  });

  it("passes on what it says when it cannot start", async () => {
    const fake = installFakeClaude(root, { broken: "Your organization blocks this app" });
    await expect(catalog({ HOME: root, ...fake.env })).rejects.toThrow(
      "Claude Code could not start. It said: Your organization blocks this app",
    );
  });

  it("says how its version check failed, and what it said", async () => {
    const fake = installFakeClaude(root);
    const failsWith = async (script: string, reason: string) => {
      writeFileSync(fake.executable, script);
      await expect(catalog({ HOME: root, ...fake.env })).rejects.toThrow(
        `Claude Code could not start. Run claude in Terminal to see why. (${reason})`,
      );
    };
    await failsWith(
      "#!/bin/sh\necho 'Missing X server or $DISPLAY' >&2\necho 'Exiting.' >&2\nexit 3\n",
      "it ended with exit code 3 and said: Missing X server or $DISPLAY Exiting.",
    );
    await failsWith("#!/bin/sh\nkill -KILL $$\n", "it was stopped by SIGKILL");
    await failsWith("#!/nowhere/sh\n", `spawn ${fake.executable} ENOENT`);
    // The same check with a shorter limit.
    const slow = await promisify(execFile)("sleep", ["30"], { timeout: 100 }).catch(
      (error) => error,
    );
    expect(startFailure(slow, 100)).toBe("it didn’t answer within 0.1 seconds");
  });

  it("gives up on a start that never finishes, says so, and starts again when asked", async () => {
    const fake = installFakeClaude(root, { ignoresSettings: true });
    const id = "60000000-0000-4000-8000-00000000000a";
    const settled: string[] = [];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const session = await claude({ HOME: root, ...fake.env }).open({
      sessionId: id,
      integrationId: "cake.claude",
      nativeRef: id,
      workingDirectory: root,
      host: { resources: async () => ({ instructions: "" }) },
      emit: (event) => {
        if (event.type === "settled") settled.push(event.result ?? event.outcome);
      },
    });
    const send = (turnId: string) =>
      session.submit({ turnId, text: "Hello", delivery: "prompt" }).then(
        () => "sent",
        (error: Error) => error.message,
      );
    const given = () =>
      fake.log().some(({ request }) => request?.subtype === "apply_flag_settings");
    let outcome: string | undefined;
    void send("first").then((value) => {
      outcome = value;
    });
    await vi.waitFor(() => expect(given()).toBe(true), 5_000);
    expect(outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(outcome).toBe("Claude Code took too long to start. Try again."));
    // It never reached Claude, and the program that hung is gone.
    expect(await session.receipt?.("first")).toBeUndefined();
    expect(fake.log().some(({ event }) => event === "user")).toBe(false);
    await fake.ended();
    fake.set({});
    expect(await send("second")).toBe("sent");
    await vi.waitFor(() => expect(settled).toEqual(["Echo: Hello"]), 5_000);
    await session.close();
    await fake.ended();
  });

  it("refuses a model or effort that it does not offer", async () => {
    const fake = installFakeClaude(root);
    const { models } = claude({ HOME: root, ...fake.env });
    const validate = (modelId: string, effort?: string) =>
      models!.validate!({
        provider: "claude",
        modelId,
        ...(effort ? { options: { effort } } : {}),
      });
    await expect(validate("default", "high")).resolves.toBeUndefined();
    await expect(validate("default", "extreme")).rejects.toThrow("doesn’t support that effort");
    await expect(validate("haiku", "high")).rejects.toThrow("Haiku 4.5 doesn’t support");
    await expect(validate("gone")).rejects.toThrow("Claude Code doesn’t offer gone");
  });

  it("starts a message on the last known models, and still refuses one that is gone", async () => {
    const fake = installFakeClaude(root, { withdrawn: "haiku" });
    vi.useFakeTimers({ toFake: ["Date"] });
    const plugin = claude({ HOME: root, ...fake.env });
    const models = plugin.models!;
    const lists = () => fake.log().filter(({ event }) => event === "start").length;
    const old = await models.catalog();
    expect(lists()).toBe(1);
    vi.setSystemTime(Date.now() + 6 * 60 * 60_000);
    expect(await models.catalog({ cached: true })).toEqual(old);
    expect(lists()).toBe(1);

    // The old list lacks a model that is new, so Claude Code is asked again before it is refused.
    fake.set({ withdrawn: "opus" });
    const choose = (modelId: string) =>
      models.validate!({ provider: "claude", modelId }, undefined, old);
    await choose("opus");
    expect(lists()).toBe(1);
    await choose("haiku");
    expect(lists()).toBe(2);
    await expect(choose("gone")).rejects.toThrow("Claude Code doesn’t offer gone");

    // The old list still had this one. The session that starts with it finds out.
    const id = "60000000-0000-4000-8000-00000000000b";
    const session = await plugin.open({
      sessionId: id,
      integrationId: "cake.claude",
      nativeRef: id,
      workingDirectory: root,
      model: { provider: "claude", modelId: "opus" },
      host: { resources: async () => ({ instructions: "" }) },
      emit: () => undefined,
    });
    await expect(
      session.submit({ turnId: "first", text: "Hello", delivery: "prompt" }),
    ).rejects.toThrow("Claude Code doesn’t offer opus. Choose another model.");
    expect(await session.receipt?.("first")).toBeUndefined();
    await session.close();
    await fake.ended();
    expect(fake.log().some(({ event }) => event === "user")).toBe(false);
  });

  it("never sends a message that was canceled while it started", async () => {
    const fake = installFakeClaude(root, { startsAfter: 1_000 });
    const id = "60000000-0000-4000-8000-00000000000c";
    const settled: string[] = [];
    const session = await claude({ HOME: root, ...fake.env }).open({
      sessionId: id,
      integrationId: "cake.claude",
      nativeRef: id,
      workingDirectory: root,
      host: { resources: async () => ({ instructions: "" }) },
      emit: (event) => {
        if (event.type === "settled") settled.push(event.result ?? event.outcome);
      },
    });
    const cancel = new AbortController();
    const first = session.submit(
      { turnId: "first", text: "First", delivery: "prompt" },
      cancel.signal,
    );
    await vi.waitFor(
      () => expect(fake.log().some(({ event }) => event === "start")).toBe(true),
      5_000,
    );
    expect(session.startingSince).toEqual(expect.any(Number));
    cancel.abort(new Error("Canceled"));
    // At once, while Claude Code is still starting. The next message uses the same start.
    await expect(first).rejects.toThrow("Canceled");
    expect(session.startingSince).toEqual(expect.any(Number));
    expect(await session.receipt?.("first")).toBeUndefined();
    await session.submit({ turnId: "second", text: "Second", delivery: "prompt" });
    expect(session.startingSince).toBeUndefined();
    await vi.waitFor(() => expect(settled).toEqual(["Echo: Second"]), 5_000);
    expect(fake.log().filter(({ event }) => event === "start")).toHaveLength(1);
    expect(fake.log().filter(({ event }) => event === "user")).toHaveLength(1);
    await session.close();
    await fake.ended();
  });

  it("shows a finished session while Claude is off or missing, without running anything", async () => {
    const fake = installFakeClaude(root);
    const env = { HOME: root, ...fake.env };
    const dataDir = join(root, "data");
    const id = "50000000-0000-4000-8000-00000000000a";
    const binding = { sessionId: id, integrationId: "cake.claude", nativeRef: id };
    const running = claude(env);
    await running.initialize!({ dataDir });
    const settled = Promise.withResolvers<void>();
    const session = await running.open({
      ...binding,
      dataDir,
      workingDirectory: root,
      host: { resources: async () => ({ instructions: "Be brief." }) },
      emit: (event) => event.type === "settled" && settled.resolve(),
    });
    await session.submit({ turnId: "t", text: "Fix the greeting", delivery: "prompt" });
    await settled.promise;
    await session.close();
    const { parts } = await session.snapshot();
    // The program still logs its own end after the session has closed.
    await vi.waitFor(() => expect(fake.log().at(-1)?.event).toBe("end"), 10_000);
    const starts = fake.log().length;

    for (const [name, value] of Object.entries({ ...env, CAKE_CLAUDE_EXECUTABLE: "/nowhere" }))
      vi.stubEnv(name, value);
    const entry = builtinIntegrations.find((builtin) => builtin.id === "cake.claude");
    const history = await entry!.readHistory!(dataDir);
    const shown = await history.inspect(binding, root);
    expect(shown?.parts?.map((part) => part.id)).toEqual(parts?.map((part) => part.id));
    expect(shown?.usage?.cost).toBe(0.01);
    // Nor does opening it while Claude is on: only sending needs the program.
    const missing = await claude().open({
      ...binding,
      dataDir,
      workingDirectory: root,
      host: { resources: async () => ({ instructions: "Be brief." }) },
      emit: () => undefined,
    });
    expect((await missing.snapshot()).parts).toHaveLength(parts?.length ?? 0);
    await expect(
      missing.submit({ turnId: "u", text: "Hello", delivery: "prompt" }),
    ).rejects.toThrow("Claude Code isn’t installed");
    expect(await missing.receipt?.("u")).toBeUndefined();
    await missing.close();
    expect(fake.log()).toHaveLength(starts);

    // Claude Code tidies away old transcripts. That is not an empty conversation.
    rmSync(join(fake.config, "projects"), { recursive: true });
    expect((await history.inspect(binding, root))?.parts).toEqual([
      expect.objectContaining({ title: "Claude Code no longer has this conversation" }),
    ]);
    // An ID typed into Attach Session that matches nothing is refused.
    expect(await history.inspect({ ...binding, sessionId: "other", nativeRef: "../x" }, root)).toBe(
      undefined,
    );
  });

  it("names who pays", () => {
    const subscription = {
      subscriptionType: "Claude Pro",
      email: "a@b.c",
      tokenSource: "claude.ai",
    };
    expect(accountLabel(subscription)).toBe("Pro plan · a@b.c");
    expect(accountLabel({ ...subscription, apiKeySource: "apiKeyHelper" })).toBe(
      "API key from apiKeyHelper · a@b.c",
    );
    expect(accountLabel({ apiProvider: "bedrock" })).toBe("Amazon Bedrock");
    expect(isSignedOut({ tokenSource: "none", apiKeySource: "none" })).toBe(true);
    expect(isSignedOut({ tokenSource: "none", apiKeySource: "apiKeyHelper" })).toBe(false);
    // An older report that leaves the field out proves nothing.
    expect(isSignedOut({})).toBe(false);
    // A token is what gets charged, even when Claude Code also knows an email address.
    expect(accountLabel({ email: "a@b.c", tokenSource: "ANTHROPIC_AUTH_TOKEN" })).toBe(
      "Token from ANTHROPIC_AUTH_TOKEN · a@b.c",
    );
  });

  it("calls a key a key, in whichever field Claude Code reports it", () => {
    // What a real `claude` with an apiKeyHelper reports.
    const account = { tokenSource: "apiKeyHelper", apiProvider: "firstParty" as const };
    expect(accountLabel(account)).toBe("API key from apiKeyHelper");
    expect(billedToPlan(account)).toBe(false);
    expect(isSignedOut(account)).toBe(false);
  });

  it("counts only a clear report of a subscription as the plan", () => {
    const plan = { subscriptionType: "max", email: "a@b.c", tokenSource: "claude.ai" };
    for (const account of [
      plan,
      { ...plan, apiKeySource: "none", apiProvider: "firstParty" as const },
      { subscriptionType: "Claude Pro" },
    ])
      expect(billedToPlan(account), JSON.stringify(account)).toBe(true);
    for (const account of [
      {},
      { email: "a@b.c" },
      { ...plan, tokenSource: "ANTHROPIC_AUTH_TOKEN" },
      { ...plan, apiKeySource: "apiKeyHelper" },
      { ...plan, apiProvider: "gateway" as const },
      { apiProvider: "bedrock" as const },
    ])
      expect(billedToPlan(account), JSON.stringify(account)).toBe(false);
  });
});
