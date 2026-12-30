import { spawn } from "node:child_process";
import { once } from "node:events";
import { agentProcess, bindProcessLog } from "../../../../src/services/diagnostics/agent-process";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { afterEach, expect, vi } from "vitest";
import { searchDiagnostics } from "../../../../src/domain/diagnostics/searchDiagnostics";
import { makeDiagnosticsLive } from "../../../../src/services/diagnostics/DiagnosticsLive";
import { makeResourceIncidentsLive } from "../../../../src/services/diagnostics/ResourceIncidents";
import codex from "../../../../src/services/integrations/builtin/codex/adapter";
import claude from "../../../../src/services/integrations/builtin/claude/adapter";
import antigravity from "../../../../src/services/integrations/builtin/antigravity/adapter";
import { installFakeClaude } from "../../../helpers/fakeClaude";
import { installFakeAgy } from "../../../helpers/fakeAgy";
import { codexAccount, installFakeCodex } from "../../../helpers/fakeCodex";
import {
  inBackend,
  openIntegrationSession,
  sessionId,
  temporaryRoot,
} from "../../helpers/integrationSession";

afterEach(() => vi.unstubAllEnvs());
const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const privateText = "PRIVATE_PROMPT_6d42";

it.live("an unrequested signal is unknown; no exit observation means no exit entry", () =>
  Effect.gen(function* () {
    const logs = yield* temporaryRoot;
    const diagnostics = () =>
      Layer.merge(
        makeDiagnosticsLive(logs, "desktop", { isLong: () => true }),
        makeResourceIncidentsLive(logs),
      );
    const emit = () => {};
    yield* Effect.gen(function* () {
      yield* bindProcessLog(emit);
      const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"]);
      try {
        const observer = agentProcess({ emit, sessionId, integrationId: "independent" });
        observer.observe(child);
        yield* Effect.promise(() => once(child, "spawn"));
        const exit = once(child, "exit");
        child.kill("SIGTERM");
        yield* Effect.promise(() => exit);
        observer.stopping("close"); // Cleanup after the exit cannot change the evidence.
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }
      yield* Effect.logInfo("Agent process started", { sessionId, pid: 99101 });
    }).pipe(Effect.provide(diagnostics()));
    const page = yield* searchDiagnostics({ sessionId, order: "oldest" }).pipe(
      Effect.provide(diagnostics()),
    );
    if (!("entries" in page)) throw new Error("Expected timeline");
    expect(page.entries.map((row) => row.summary)).toEqual([
      expect.stringContaining("Agent process started"),
      expect.stringContaining("signal=SIGTERM stopRequest=unknown"),
      expect.stringContaining("Agent process started pid=99101"),
    ]);
  }).pipe(Effect.provide(platform)),
);

it.live.each(["codex", "claude", "antigravity", "crash"] as const)(
  "reconstructs an actual %s session after losing the entire runtime",
  (program) =>
    Effect.gen(function* () {
      const root = yield* temporaryRoot;
      const logs = join(root, "logs");
      const diagnostics = () =>
        Layer.merge(
          makeDiagnosticsLive(logs, "desktop", { isLong: () => true }),
          makeResourceIncidentsLive(root),
        );
      const env = { HOME: root, PATH: process.env.PATH };
      const fixture = () => {
        if (program === "claude") {
          const fake = installFakeClaude(root);
          vi.stubEnv("CLAUDE_CONFIG_DIR", fake.config);
          return { plugin: claude({ ...env, ...fake.env }), ended: fake.ended };
        }
        if (program === "antigravity") {
          const fake = installFakeAgy(root);
          return { plugin: antigravity({ ...env, ...fake.env }), ended: fake.ended };
        }
        const executable = join(root, "codex");
        installFakeCodex(executable, { account: codexAccount, version: "0.180.0-alpha.5.1" });
        return {
          plugin: codex({ ...env, CAKE_CODEX_EXECUTABLE: executable }),
          ended: async () => {},
        };
      };
      const { plugin, ended } = fixture();
      const dataDir = join(root, "data");
      yield* Effect.promise(async () => plugin.initialize?.({ dataDir }));
      const provider = program === "crash" || program === "codex" ? "openai" : program;
      yield* inBackend(
        Effect.gen(function* () {
          const session = yield* openIntegrationSession({
            configuration: {
              integration: plugin.id,
              provider,
              modelId: provider === "openai" ? "gpt-test" : "default",
              thinkingLevel: "off",
              fastMode: false,
            },
          });
          const answer = yield* session.ask(
            program === "crash" ? `${privateText} CRASH` : privateText,
          );
          expect(answer.outcome).toBe(program === "crash" ? "failed" : "complete");
        }),
        root,
        { ...plugin, open: (request) => plugin.open({ ...request, dataDir }) },
      ).pipe(Effect.ensuring(Effect.promise(ended)), Effect.provide(diagnostics()));
      const result = yield* searchDiagnostics({ sessionId, order: "oldest" }).pipe(
        Effect.provide(diagnostics()),
      );
      if (!("entries" in result)) throw new Error("Expected timeline");
      const summaries = result.entries.map(({ summary }) => summary);
      const processes = result.entries.filter(({ summary }) => summary.includes("Agent process"));
      expect(processes[0]?.summary).toContain("Agent process started");
      const pid = Number(/pid=(\d+)/.exec(processes[0]!.summary)?.[1]);
      expect(pid).toBeGreaterThan(1);
      expect(processes.at(-1)?.summary).toContain(
        `Agent process exited integration=${plugin.id} pid=${pid}`,
      );
      expect(processes.at(-1)?.summary).toMatch(
        program === "crash"
          ? /code=1 stopRequest=unknown/
          : /(?:code=\d+|signal=SIG\w+) stopRequest=cake/,
      );
      expect(processes.filter(({ summary }) => summary.includes("stop requested"))).toHaveLength(
        program === "crash" ? 0 : 1,
      );
      expect(summaries.join("\n")).toMatch(
        /turn accepted.*turnId=([\w-]+)[\s\S]*turn settled.*turnId=\1/,
      );
      const accepted = result.entries.find(({ summary }) => summary.includes("turn accepted"));
      expect(accepted?.trace).toMatch(/^[0-9a-f]{32}$/);
      expect(processes[0]?.trace).toMatch(/^[0-9a-f]{32}$/);
      expect(processes.at(-1)?.trace).toEqual(processes[0]?.trace);
      const byPid = yield* searchDiagnostics({ pid, order: "oldest" }).pipe(
        Effect.provide(diagnostics()),
      );
      expect(byPid).toMatchObject({ entries: processes });
      const disk = yield* (yield* FileSystem.FileSystem).readFileString(join(logs, "desktop.log"));
      expect(disk + JSON.stringify(result)).not.toMatch(
        /PRIVATE_PROMPT|app-server|ada@example|--model|ANTHROPIC_API_KEY/,
      );
      expect(disk).not.toContain(root);
    }).pipe(Effect.provide(platform)),
  20_000,
);
