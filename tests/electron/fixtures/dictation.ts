import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Page } from "@playwright/test";
import { _electron as electron } from "../../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { cakeWorkspaceSessionDirectory } from "../../../src/services/pi/runtime/session-discovery";
import { store, windowStateChildren, windowStateDocument } from "../../fixtures/window-state";

const repositoryRoot = resolve(import.meta.dirname, "../../..");

/** Use Chromium's silent render clock in isolated composer tests. A hardware sink can
 * report a running AudioContext yet deliver no frames when Electron is in the background.
 * The fake input device, real audio worklet and recognition RPC remain in the path. */
async function useSilentAudioOutput(page: Page) {
  await page.evaluate(() => {
    const NativeContext = window.AudioContext;
    window.AudioContext = class extends NativeContext {
      constructor(options?: AudioContextOptions) {
        const silentOptions = { ...options, sinkId: { type: "none" } };
        super(silentOptions);
      }
    };
  });
}

/** Isolated profile with fake native dictation assets and a scriptable external recognizer. */
export async function dictationFixture(
  options: {
    dictationEnabled?: boolean;
    myVoice?: boolean;
    voiceSend?: boolean;
    preventAutomaticRefocus?: boolean;
    modelReferences?: boolean;
    providerUrl?: string;
    utilityModel?: boolean;
    theme?: "dark" | "light";
    silentOutput?: boolean;
    coldSession?: boolean;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "cake-dictation-smoke-"));
  const userData = join(root, "user-data"),
    project = join(root, "project"),
    cakeHome = join(root, "cake-home");
  const sessionId = "d1c7a710-0000-4000-8000-000000000001";
  const sessions = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
  const dictation = join(userData, "dictation"),
    model = join(dictation, "model");
  await Promise.all([
    mkdir(sessions, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
    mkdir(model, { recursive: true }),
    mkdir(join(dictation, "ctc"), { recursive: true }),
  ]);
  if (options.providerUrl)
    await writeFile(
      join(cakeHome, "pi", "models.json"),
      JSON.stringify({
        providers: {
          fixture: {
            baseUrl: options.providerUrl,
            apiKey: "fixture",
            api: "openai-completions",
            models: [
              {
                id: "fixture",
                name: "Fixture",
                reasoning: false,
                input: ["text"],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 128_000,
                maxTokens: 1024,
              },
            ],
          },
        },
      }),
    );
  // Fake native assets only. Never download speech models in an Electron workflow test.
  await writeFile(
    join(dictation, "ctc", "installed.json"),
    JSON.stringify({ revision: "fixture" }),
  );
  const control = join(model, "control.json");
  const configure = (value: {
    ready: boolean;
    hold?: boolean;
    holdDetection?: boolean;
    holdSpeaker?: boolean;
    speech?: boolean;
    text?: string;
    finalText?: string;
    error?: string;
  }) => writeFile(control, JSON.stringify(value));
  await configure({ ready: false, hold: true });
  await writeFile(join(dictation, "settings.json"), JSON.stringify({ modelPath: model }));
  const helper = join(root, "cake-dictation");
  // Fake only the external native process. Real Service, RPC, Store, audio worklet and React input.
  await writeFile(
    helper,
    `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const readline = require('node:readline');
const directory = process.argv[2]; const control = path.join(directory, 'control.json');
const config = () => JSON.parse(fs.readFileSync(control, 'utf8'));
const wait = (predicate) => new Promise(resolve => { const check = () => { try { if (predicate(config())) { watcher.close(); resolve(); } } catch {} }; const watcher = fs.watch(directory, check); check(); });
const reply = value => process.stdout.write(JSON.stringify(value) + '\\n');
(async () => {
  fs.appendFileSync(path.join(directory, 'starts.jsonl'), JSON.stringify({ pid: process.pid }) + '\\n');
  await wait(value => value.ready); reply({ ready: true });
  const requestPath = path.join(directory, 'request.json');
  let count = fs.existsSync(requestPath) ? JSON.parse(fs.readFileSync(requestPath, 'utf8')).count : 0;
  let finals = 0;
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const request = JSON.parse(line);
    if (request.operation === 'prepareVocabulary') { reply({ prepared: true }); continue; }
    if (request.operation === 'enroll') {reply({embedding:Array(256).fill(1/16)});continue;}
    if (request.operation === 'prepareSpeaker') {
      fs.appendFileSync(path.join(directory, 'speaker.jsonl'), '{}\\n');
      await wait(value => !value.holdSpeaker); reply({ speakerPrepared: true, reused: false, protocolVersion: 6 }); continue;
    }
    if (request.operation === 'endRound') { reply({ roundEnded: true }); continue; }
    if (request.operation === 'detectSpeech') {
      if (config().holdDetection) fs.writeFileSync(path.join(directory, 'detection.json'), JSON.stringify({ held: true }));
      await wait(value => !value.holdDetection);
      const data = Buffer.from(request.pcm, 'base64'); let energy = 0; for (let i = 0; i < data.length; i += 4) energy += data.readFloatLE(i) ** 2;
      reply({ speech: config().speech ?? (data.length > 0 && Math.sqrt(energy / (data.length / 4)) > 0.003) }); continue;
    }
    fs.writeFileSync(path.join(directory, 'request.json'), JSON.stringify({ count: ++count, finals: request.final ? ++finals : finals, final: request.final, id: request.utteranceId, vocabulary: request.vocabulary }));
    await wait(value => !value.hold); const value = config(); reply(value.error ? { error: value.error } : { text: request.final ? (value.finalText ?? value.text ?? '') : (value.text ?? '') });
    fs.writeFileSync(path.join(directory, 'response.json'), JSON.stringify({ count }));
  }
})();
`,
  );
  await chmod(helper, 0o755);
  const timestamp = new Date(0).toISOString();
  await writeFile(
    join(userData, "window-state.json"),
    windowStateDocument({
      ...windowStateChildren({
        project,
        sessionId: options.coldSession ? undefined : sessionId,
        theme: options.theme ?? "dark",
      }),
      ...(options.dictationEnabled
        ? {
            dictationStore: store({
              enabled: true,
              preventAutomaticRefocus: options.preventAutomaticRefocus ?? true,
            }),
          }
        : {}),
      ...(options.myVoice || options.voiceSend
        ? {
            speechInputSettingsStore: store({
              preferences: {
                dictationVoiceIds: options.myVoice ? ["me"] : null,
                dictationVoiceSend: options.voiceSend ?? false,
              },
            }),
          }
        : {}),
    }),
  );
  const appData = {
    projects: [{ path: project, name: "project", addedAt: timestamp, lastOpenedAt: timestamp }],
    ...(options.modelReferences
      ? {
          modelPresets: [
            {
              id: "00000000-0000-4000-8000-000000000001",
              name: "Reference fixture",
              provider: "anthropic",
              modelId: "fixture",
              thinkingLevel: "off",
              fastMode: false,
            },
          ],
        }
      : {}),
  };
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify(
      options.utilityModel
        ? {
            version: 11,
            data: {
              ...defaultApplicationState(),
              ...appData,
              utilityModel: { provider: "fixture", modelId: "fixture", thinkingLevel: "off" },
            },
          }
        : { schemaVersion: 1, ...appData },
    ),
  );
  await writeFile(
    join(sessions, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
      ...(options.providerUrl
        ? [
            {
              type: "model_change",
              id: "model",
              parentId: null,
              timestamp,
              provider: "fixture",
              modelId: "fixture",
            },
          ]
        : []),
      {
        type: "message",
        id: "user-1",
        parentId: options.providerUrl ? "model" : null,
        timestamp,
        message: { role: "user", content: [{ type: "text", text: "Explain this" }], timestamp: 0 },
      },
      {
        type: "message",
        id: "assistant-1",
        parentId: "user-1",
        timestamp,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Inspect this implementation before changing it." }],
          api: options.providerUrl ? "openai-completions" : "anthropic-messages",
          provider: options.providerUrl ? "fixture" : "anthropic",
          model: "fixture",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: 1,
        },
      },
    ]
      .map((value) => JSON.stringify(value))
      .join("\n") + "\n",
  );
  const launch = async (native?: { helper: string; model: string }) => {
    if (native)
      await writeFile(
        join(dictation, "settings.json"),
        JSON.stringify({ modelPath: native.model }),
      );
    const application = await electron.launch({
      args: [
        repositoryRoot,
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        ...(native ? ["--autoplay-policy=no-user-gesture-required"] : []),
      ],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        // A coding session can inherit the live dev URL; always test this worktree's build.
        ELECTRON_RENDERER_URL: "",
        CAKE_SMOKE_DICTATION_HELPER: native?.helper ?? helper,
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    if (options.myVoice || native) {
      // Isolate test profiles from the OS keychain. No personal data, only synthetic or public fixtures.
      await application.evaluate(({ safeStorage }) => {
        safeStorage.isAsyncEncryptionAvailable = async () => true;
        safeStorage.encryptStringAsync = async (value) => Buffer.from(value);
        safeStorage.decryptStringAsync = async (value) => ({
          result: value.toString(),
          shouldReEncrypt: false,
        });
      });
      if (options.myVoice)
        await writeFile(
          join(dictation, "voices.enc"),
          JSON.stringify({
            version: 1,
            voices: [{ id: "me", name: "My voice", embedding: Array(256).fill(1 / 16) }],
          }),
        );
    }
    if (options.silentOutput) {
      try {
        await useSilentAudioOutput(await application.firstWindow());
      } catch (error) {
        await application.close();
        throw error;
      }
    }
    return application;
  };
  return { root, userData, cakeHome, sessionId, dictation, model, configure, launch };
}
