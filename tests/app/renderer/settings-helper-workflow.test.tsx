/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { Effect, Fiber, Layer, ManagedRuntime, Stream } from "effect";
import { observer } from "r-state-tree/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultApplicationState,
  type ApplicationState as ApplicationValue,
} from "../../../src/contracts/application/application-data";
import type { CakeEvent } from "../../../src/contracts/application/cake-rpc-contract";
import { settingsCatalog } from "../../../src/contracts/application/settings-catalog";
import { changeVocabulary, listVocabulary } from "../../../src/contracts/dictation/vocabulary";
import type { TemporaryAgentTask } from "../../../src/contracts/pi/temporary-agent";
import type { JsonObject, JsonValue } from "../../../src/contracts/serialization/json-contract";
import * as application from "../../../src/domain/application/application";
import * as catalog from "../../../src/domain/application/settingsCatalog";
import * as settingsHelper from "../../../src/domain/application/settingsHelper";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import {
  backendPlace,
  settingsWithoutControl,
  shownPlaces,
} from "../../../src/renderer/settings-helper/places";
import { windowSettings } from "../../../src/renderer/settings-helper/window-settings";
import { ClientConnections } from "../../../src/services/clients/ClientConnections";
import { mergePiDocumentSetting } from "../../../src/services/pi/live/PiSettingsLive";
import { makePiSettingsLayer, PiSettings } from "../../../src/services/pi/PiSettings";
import {
  RendererRequestCoordinator,
  RendererRequestCoordinatorLive,
} from "../../../src/services/renderer-requests/RendererRequestCoordinator";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import { ConnectedClientsLive } from "../../helpers/connectedClients";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeClientEvents } from "../../helpers/fakes/clientEvents";
import { fakePiModels } from "../../helpers/fakes/piModels";
import { modelPresetPromptsTestLayer } from "../helpers/modelPresetPrompts";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const reserve = "pi.compactionReserveTokens";
const initial = (): ApplicationValue => ({
  ...defaultApplicationState(),
  utilityModel: { provider: "test", modelId: "small", thinkingLevel: "low" },
});

/** What the model of one request sees and can do. */
interface Thinking {
  readonly prompt: string;
  readonly signal: AbortSignal;
  call(tool: string, input: JsonObject): Promise<string>;
}
type Think = (request: Thinking) => Promise<string>;

/** The real app from his bubble to the settings files. Only the model and the disk are fakes. */
async function fixture({
  state = initial(),
  browserHost = false,
}: { state?: ApplicationValue; browserHost?: boolean } = {}) {
  let saved = state;
  let document = "{}";
  const manager = SettingsManager.fromStorage(
    {
      withLock(scope, update) {
        const next = update(scope === "global" ? document : undefined);
        if (scope === "global" && next !== undefined) document = next;
      },
    },
    { projectTrusted: true },
  );
  let onEvent: (event: CakeEvent) => void = () => undefined;
  const events = fakeClientEvents({
    sendTo: (_connectionId, event) => {
      onEvent(event);
      return true;
    },
    broadcast: (event) => onEvent(event),
  });
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      modelPresetPromptsTestLayer,
      ApplicationState.layer.pipe(
        Layer.provide(
          Layer.succeed(
            ApplicationStorage,
            ApplicationStorage.of({
              load: () => Effect.succeed({ state: saved, source: "current" }),
              save: (value) => Effect.sync(() => void (saved = value)),
            }),
          ),
        ),
      ),
      makePiSettingsLayer(manager, (update) =>
        Effect.sync(() => {
          document = JSON.stringify(mergePiDocumentSetting(JSON.parse(document), update));
        }),
      ),
      RendererRequestCoordinatorLive.pipe(
        Layer.provideMerge(Layer.merge(ConnectedClientsLive, events)),
      ),
      fakeCakeSessionRuntimes({ reloadAll: () => Effect.void }),
      fakePiModels({ resolve: () => Effect.succeed({} as never) }),
    ),
  );
  await runtime.runPromise(Effect.flatMap(ApplicationState, (owner) => owner.initialize()));
  const connectionId = await runtime.runPromise(
    Effect.map(ClientConnections, (clients) => clients.desktop(42)),
  );

  const thoughts: Think[] = [];
  const requests: TemporaryAgentTask[] = [];
  const runAgent = async (task: TemporaryAgentTask) => {
    requests.push(task);
    const think = thoughts.shift();
    if (!think) throw new Error("The test has no answer for this request");
    const text = await think({
      prompt: task.prompt,
      signal: task.signal,
      call: async (name, input) => {
        const tool = task.tools.find((candidate) => candidate.name === name);
        if (!tool) throw new Error(`He has no tool ${name}`);
        return (await tool.execute(input, task.signal)).text;
      },
    });
    return { text, tokens: 0, costUsd: 0 };
  };

  let vocabulary: Parameters<typeof changeVocabulary>[0] = { revision: 1, entries: [] };
  const fixture = createRendererStoreFixture({
    browserHost,
    client: {
      dictation: {
        listVoices: async () => ({ voices: [] }),
        listVocabulary: async (input) => listVocabulary(vocabulary, input),
        changeVocabulary: async (change) => {
          vocabulary = changeVocabulary(vocabulary, change, crypto.randomUUID());
          return vocabulary;
        },
      },
      piSettings: {
        get: (options) =>
          runtime.runPromise(
            Effect.flatMap(PiSettings, (pi) => pi.load()),
            options,
          ),
      },
      settingsHelper: {
        settings: (options) => runtime.runPromise(catalog.all(), options),
        change: ({ writes }, options) => runtime.runPromise(catalog.change(writes), options),
        ask: (input, options) =>
          runtime.runPromise(settingsHelper.ask(input, { connectionId, runAgent }), options),
        respond: ({ callId, result }, options) =>
          runtime.runPromise(
            Effect.flatMap(RendererRequestCoordinator, (coordinator) =>
              coordinator.respondSettingsHelperCall(connectionId, callId, result),
            ),
            options,
          ),
      },
      workspaces: {
        setPostProcessPromptsOnSend: (enabled, options) =>
          runtime.runPromise(application.setPostProcessPromptsOnSend(enabled), options),
      },
    },
  });
  const root = fixture.root;
  const settings = root.settingsStore;
  onEvent = (event) => {
    if (event.type === "pi-settings-changed") settings.providers.piSettings = event.settings;
    if (event.type === "settings-helper-call-requested") void settings.helper.receive(event);
  };
  const observation = runtime.runFork(
    Effect.flatMap(ApplicationState, (owner) =>
      Stream.runForEach(owner.changes(), (projection) =>
        Effect.sync(() => settings.applyApplicationState(projection.revision, projection.state)),
      ),
    ),
  );
  const user = userEvent.setup();
  const App = observer(() =>
    root.appShellStore.applicationSurface === "settings" ? (
      <SettingsPage settings={settings} />
    ) : null,
  );
  act(() => root.appShellStore.showSettings());
  const view = render(<App />);
  const read = async (key: string) =>
    (await runtime.runPromise(catalog.all())).find((setting) => setting.key === key)?.value;
  const field = () => screen.getByRole("textbox", { name: "Ask about settings" });

  return {
    root,
    settings,
    user,
    requests,
    saved: () => saved,
    read,
    /** As the user or an agent does it elsewhere. */
    write: (key: string, value: JsonValue) =>
      runtime.runPromise(catalog.change([{ key, value }])).then(() => undefined),
    vocabulary: () => vocabulary.entries.map(({ text, aliases }) => ({ text, aliases })),
    open: () => user.keyboard("{Control>}{Shift>}J{/Shift}{/Control}"),
    leave: () => act(() => root.appShellStore.returnToConversation()),
    comeBack: () => act(() => root.appShellStore.showSettings()),
    /** Sends a message without waiting for the answer. */
    async send(message: string, think: Think) {
      thoughts.push(think);
      await user.clear(field());
      await user.type(field(), `${message}{Enter}`);
    },
    async ask(message: string, think: Think) {
      // He would report a failed expectation as his answer.
      let failed: { readonly error: unknown } | undefined;
      const checked: Think = (request) =>
        think(request).catch((error) => {
          failed = { error };
          throw error;
        });
      const answers = settings.helper.turns.filter(({ role }) => role === "helper").length;
      await this.send(message, checked);
      await waitFor(
        () =>
          expect(settings.helper.turns.filter(({ role }) => role === "helper")).toHaveLength(
            answers + 1,
          ),
        { timeout: 5_000 },
      );
      if (failed) throw failed.error;
      return settings.helper.turns.at(-1)?.text;
    },
    conversation: () =>
      Array.from(
        screen.queryByRole("log", { name: "Conversation" })?.querySelectorAll("[data-turn]") ?? [],
        (turn) => turn.textContent,
      ),
    async [Symbol.asyncDispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
      await runtime.runPromise(Fiber.interrupt(observation));
      await runtime.dispose();
    },
  };
}

const change =
  (key: string, value: JsonValue, reply = "Done."): Think =>
  async ({ call }) => {
    await call("change_setting", { key, value });
    return reply;
  };
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: Error) => error.message,
  );

beforeEach(() => {
  // jsdom has none.
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      // jsdom has no animations.
      matches: query.includes("reduce"),
      addEventListener() {},
      removeEventListener() {},
    })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the little guy's conversation", () => {
  it("answers a follow-up from the turn before it and from the values of right now", async () => {
    await using h = await fixture();
    await h.open();
    await h.ask("keep more room before it compacts", change(reserve, 20_000, "It is 20,000 now."));
    expect(await h.read(reserve)).toBe(20_000);
    // By hand, without telling him.
    await h.write(reserve, 24_000);

    await h.ask("a bit more", async ({ prompt, call }) => {
      const conversation = prompt.slice(prompt.indexOf("The conversation so far"));
      expect(conversation).toContain("User: keep more room before it compacts");
      expect(conversation).toContain("You: It is 20,000 now.");
      expect(conversation).toContain(`change c1: Compaction reserve (${reserve})`);
      expect(prompt).toContain(`- ${reserve} | Compaction reserve | 24000`);
      await call("change_setting", { key: reserve, value: 28_000 });
      return "28,000 now.";
    });
    expect(await h.read(reserve)).toBe(28_000);
    expect(h.conversation()).toEqual([
      "keep more room before it compacts",
      "It is 20,000 now.",
      "a bit more",
      "28,000 now.",
    ]);
  });

  it("keeps the conversation in another section and while it is closed", async () => {
    await using h = await fixture();
    await h.open();
    await h.ask("turn retry off", change("pi.retryEnabled", false, "Automatic retry is off."));
    await h.user.keyboard("{Escape}");
    expect(h.conversation()).toEqual([]);
    expect(h.root.appShellStore.applicationSurface).toBe("settings");
    await h.user.click(screen.getByRole("button", { name: "Appearance" }));
    await h.open();
    expect(h.conversation()).toEqual(["turn retry off", "Automatic retry is off."]);

    await h.ask("put it back", async ({ prompt, call }) => {
      expect(prompt).toContain("User: turn retry off");
      await call("put_back", { change: "c1" });
      return "It is on again.";
    });
    expect(await h.read("pi.retryEnabled")).toBe(true);
    // He went to the setting, in its own section.
    expect(h.settings.activePage).toBe("agent");
    expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
  });

  it("starts fresh after leaving Settings, and what he changed stays", async () => {
    await using h = await fixture();
    await h.open();
    await h.ask("make it 20000", change(reserve, 20_000));
    h.leave();
    h.comeBack();
    expect(screen.queryByRole("textbox", { name: "Ask about settings" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
    await h.open();
    expect(h.conversation()).toEqual([]);
    await h.ask("a bit less", async ({ prompt, call }) => {
      expect(prompt).not.toContain("make it 20000");
      expect(await failure(call("put_back", { change: "c1" }))).toBe("There is no change c1.");
      return "Less of what?";
    });
    expect(await h.read(reserve)).toBe(20_000);
  });

  it("stops the request in progress when the user leaves Settings", async () => {
    await using h = await fixture();
    await h.open();
    const stopped = Promise.withResolvers<{ aborted: boolean; late: string | undefined }>();
    await h.send("make it 20000", async ({ signal, call }) => {
      await new Promise((resolve) => signal.addEventListener("abort", resolve));
      const late = await failure(call("change_setting", { key: reserve, value: 20_000 }));
      stopped.resolve({ aborted: signal.aborted, late });
      return "Done.";
    });
    await waitFor(() => expect(h.requests).toHaveLength(1));
    expect(h.settings.helper.thinking).toBe(true);
    h.leave();
    const { aborted, late } = await stopped.promise;
    expect(aborted).toBe(true);
    expect(late).toBeDefined();
    expect(await h.read(reserve)).toBe(16_384);
    h.comeBack();
    await h.open();
    expect(h.conversation()).toEqual([]);
    expect(h.settings.helper.thinking).toBe(false);
  });

  it("says that he needs a utility model, and opens its setting", async () => {
    await using h = await fixture({ state: defaultApplicationState() });
    h.settings.selectPage("appearance");
    await h.open();
    const answer = await h.ask("make it dark", async () => "Never asked");
    expect(answer).toContain("I need a utility model to think with, and none is set.");
    expect(h.requests).toHaveLength(0);
    expect(h.settings.activePage).toBe("models");
  });
});

describe("his changes", () => {
  it("shows the change at the control, and Undo restores the exact earlier state", async () => {
    await using h = await fixture();
    expect(h.saved().cakePrompts).toEqual({});
    await h.open();
    const key = "prompts.worktreeSquashMessage";
    let earlier = "";
    await h.ask("start commit messages with a ticket", async ({ prompt, call }) => {
      // The text is only in reach once he reads it, and he has to read it before he replaces it.
      expect(prompt).not.toContain("Propose one squash message");
      const blind = { key, value: "Start with a ticket." };
      expect(await failure(call("change_setting", blind))).toContain("read_setting first");
      earlier = JSON.parse(await call("read_setting", { key })).value;
      await call("change_setting", { key, value: `${earlier}\nStart with a ticket.` });
      return "It starts with a ticket now.";
    });
    expect(await h.read(key)).toBe(`${earlier}\nStart with a ticket.`);
    expect(h.saved().cakePrompts).toHaveProperty("worktreeSquashMessage");
    const row = document.getElementById("setting-prompt-worktree-squash-message")!;
    expect(within(row).getByText("Before")).toBeTruthy();
    expect(within(row).getByText("Now")).toBeTruthy();
    await h.user.click(within(row).getByRole("button", { name: "Undo Squash commit message" }));
    // It has no text of its own again, so it follows a new default.
    await waitFor(() => expect(h.saved().cakePrompts).toEqual({}));
    expect(await h.read(key)).toBe(earlier);
    expect(within(row).queryByText("Before")).toBeNull();
  });

  it("does not undo over something that the user changed afterwards", async () => {
    await using h = await fixture();
    await h.open();
    await h.ask("make it 20000", change(reserve, 20_000));
    await h.write(reserve, 30_000);
    await h.user.click(await screen.findByRole("button", { name: "Undo Compaction reserve" }));
    expect(await screen.findByText(/was changed again since/)).toBeTruthy();
    expect(await h.read(reserve)).toBe(30_000);
    await h.ask("put it back", async ({ call }) => {
      expect(await failure(call("put_back", { change: "c1" }))).toContain("changed again since");
      return "You changed it yourself, so I left it.";
    });
    expect(await h.read(reserve)).toBe(30_000);
  });

  it("puts several changes of one setting back at once, but not over one of the user's", async () => {
    await using h = await fixture();
    await h.open();
    await h.ask("make it 20000", change(reserve, 20_000));
    await h.ask("more", change(reserve, 24_000));
    await h.ask("how it was at the start", async ({ call }) => {
      expect(await call("put_back", { change: "c1" })).toContain("16,384");
      return "As before.";
    });
    expect(await h.read(reserve)).toBe(16_384);

    await h.ask("make it 20000", change(reserve, 20_000));
    await h.write(reserve, 22_000);
    await h.ask("more", change(reserve, 26_000));
    await h.ask("how it was at the start", async ({ call }) => {
      expect(await failure(call("put_back", { change: "c3" }))).toContain("changed again since");
      return "I left it.";
    });
    expect(await h.read(reserve)).toBe(26_000);
  });

  it("gives a shortcut back to the action that lost it", async () => {
    await using h = await fixture();
    const { hotkeys } = h.settings;
    const before = { ...hotkeys.bindings };
    const taken = hotkeys.bindingFor("new-session");
    await h.open();
    await h.ask("that should open the terminal", async ({ call }) => {
      const result = await call("change_setting", { key: "hotkeys.toggle-terminal", value: taken });
      expect(result).toContain("This changed too");
      return "It opens the terminal, and New session has no shortcut now.";
    });
    expect(hotkeys.bindingFor("toggle-terminal")).toBe(taken);
    expect(hotkeys.bindingFor("new-session")).not.toBe(taken);
    // Both rows show the change, and either Undo reverts all of it.
    const undo = await screen.findAllByRole("button", { name: /^Undo Toggle terminal/ });
    expect(undo).toHaveLength(2);
    await h.user.click(undo[1]!);
    await waitFor(() => expect(hotkeys.bindings).toEqual(before));
  });

  it("teaches dictation a word, and takes only that word back", async () => {
    await using h = await fixture();
    await h.open();
    const word = (input: JsonObject): Think => {
      return async ({ call }) => call("change_word", input);
    };
    await h.ask("I mean AGENTS.md", word({ word: "AGENTS.md", heardAs: ["agents that I'm D"] }));
    await h.ask("and Codex", word({ word: "Codex", heardAs: ["code ex"] }));
    await h.ask("also dot em dee", word({ word: "AGENTS.md", heardAs: ["agents dot em dee"] }));
    await h.ask("forget the agents one", async ({ call }) => call("put_back", { change: "c1" }));
    expect(h.vocabulary()).toEqual([{ text: "Codex", aliases: ["code ex"] }]);
  });
});

describe("his limits", () => {
  it("has no tool that changes what is only for the user", async () => {
    await using h = await fixture();
    const before = h.saved();
    await h.open();
    for (const { key } of shownPlaces)
      await h.ask(`change ${key}`, async ({ call }) => {
        const attempt = await failure(call("change_setting", { key, value: true }));
        expect(attempt, key).toContain("can't change");
        return "You have to do that.";
      });
    await h.ask("then a made-up one", async ({ call }) => {
      for (const key of ["auth.openai", "projects", "remoteAccess.enabled", "__proto__"])
        expect(await failure(call("change_setting", { key, value: true })), key).toContain(
          "There is no setting",
        );
      expect(await failure(call("read_setting", { key: "providers" }))).toContain("can't be read");
      await call("show_setting", { key: "providers", say: "Add your key here." });
      return "";
    });
    expect(h.saved()).toEqual(before);
    expect(h.settings.activePage).toBe("providers");
    expect(h.requests[0]?.tools.map(({ name }) => name)).toEqual([
      "change_setting",
      "read_setting",
      "show_setting",
      "change_word",
      "put_back",
    ]);
  });

  it("refuses a value that the setting does not take", async () => {
    await using h = await fixture();
    await h.open();
    await h.ask("make it minus five", async ({ call }) => {
      expect(await failure(call("change_setting", { key: reserve, value: -5 }))).toBeDefined();
      return "It can't go below zero.";
    });
    expect(await h.read(reserve)).toBe(16_384);
  });

  it("says in a browser what only the Mac can change", async () => {
    await using h = await fixture({ browserHost: true });
    await h.open();
    await h.ask("speak faster", async ({ prompt, call }) => {
      expect(prompt).toContain("- speech.speed | Speaking speed | only on the Mac");
      const attempt = call("change_setting", { key: "speech.speed", value: 1.5 });
      expect(await failure(attempt)).toContain("only on the Mac");
      expect(await failure(call("change_word", { word: "Codex" }))).toContain("only on the Mac");
      return "You can only change that on the Mac.";
    });
    expect(h.vocabulary()).toEqual([]);
  });

  it("changes the appearance of the device that he is asked on, and Undo follows Cake again", async () => {
    await using h = await fixture({ browserHost: true });
    await h.open();
    const { appearance } = h.settings;
    await h.ask("dark here please", async ({ prompt, call }) => {
      expect(prompt).toMatch(/- appearance\.theme \|.*Follows Cake/);
      await call("change_setting", { key: "appearance.theme", value: "dark" });
      return "It is dark on this device now.";
    });
    expect(appearance.isOwn("theme")).toBe(true);
    await h.ask("what did you change?", async ({ prompt }) => {
      expect(prompt).toMatch(/- appearance\.theme \|.*Set on this browser only/);
      return "The theme of this browser.";
    });
    await h.user.click(await screen.findByRole("button", { name: "Undo Theme" }));
    await waitFor(() => expect(appearance.isOwn("theme")).toBe(false));

    await h.ask("light, no, as on the Mac", async ({ call }) => {
      await call("change_setting", { key: "appearance.theme", value: "light" });
      expect(await call("change_setting", { key: "appearance.theme", value: null })).toContain(
        "Cake's setting",
      );
      return "It follows the Mac again.";
    });
    expect(appearance.isOwn("theme")).toBe(false);
  });
});

describe("where he finds the settings", () => {
  it("knows a place for every setting, or that it has none", async () => {
    await using h = await fixture();
    const unknown = settingsCatalog
      .map(({ key }) => key)
      .filter((key) => !backendPlace(key, h.settings) === !settingsWithoutControl.has(key));
    expect(unknown).toEqual([]);
  });

  it("finds each control on its page", async () => {
    await using h = await fixture();
    // Shown only with a session, a downloaded voice, or the desktop's backend and server.
    const conditional = new Set([
      "pi-settings-title",
      "setting-speech-voice",
      "cake-backend-title",
      "setting-passkeys",
      "setting-signed-in-browsers",
    ]);
    const places = [
      ...settingsCatalog.flatMap(({ key }) => backendPlace(key, h.settings) ?? []),
      ...windowSettings(h.settings).filter(({ targetId }) => targetId),
      ...shownPlaces,
    ];
    const missing: string[] = [];
    for (const { page, targetId } of places) {
      act(() => h.settings.requestTarget(page, targetId));
      if (conditional.has(targetId)) continue;
      await waitFor(() => expect(document.getElementById(targetId)).toBeTruthy(), {
        timeout: 300,
      }).catch(() => missing.push(`${page}: ${targetId}`));
    }
    expect(missing).toEqual([]);
  });
});
