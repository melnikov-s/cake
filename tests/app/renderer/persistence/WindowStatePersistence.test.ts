import { Schema } from "effect";
import { createStore, mount, snapshot, Store, toSnapshot, type StoreSnapshot } from "r-state-tree";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "../../../../src/contracts/serialization/json-contract";
import type { Client } from "../../../../src/renderer/client/Client";
import { createTestClient } from "../test-client";
import { createRendererStoreFixture } from "../renderer-store-fixture";
import { browserWindowState } from "../../../../src/renderer/persistence/browser-window-state";
import { WindowStatePersistence } from "../../../../src/renderer/persistence/WindowStatePersistence";
import { storeSnapshotSchema } from "../../../../src/renderer/persistence/StoreSnapshot";
import { defaultSpeechInputPreferences } from "../../../../src/utils/speech-input-settings";

it.each(["{", "null", "denied"])("preserves a tab document after failed hydration: %s", (saved) => {
  const write = vi.fn();
  const tab = browserWindowState(() => {
    if (saved === "denied") throw new Error("blocked");
    return saved;
  }, write);
  expect(() => tab.save(() => ({}))).toThrow(/Saving is disabled/);
  expect(write).not.toHaveBeenCalled();
});

it("accepts compact 0.13 snapshots, including empty keyed children and null array slots", () => {
  const compact = {
    children: { layout: { state: { selected: "one" } }, items: [null, { key: "empty" }] },
  };
  expect(Schema.decodeUnknownSync(storeSnapshotSchema)(compact)).toEqual(compact);
  expect(Schema.decodeUnknownSync(storeSnapshotSchema)({})).toEqual({});
});

it("persists an empty Store snapshot as an empty JSON object", async () => {
  using root = mount(createStore(Store));
  const save = vi.fn<Client["windowState"]["save"]>(async () => undefined);
  using persistence = new WindowStatePersistence(
    createTestClient({ windowState: { save } }),
    () => {},
  );
  persistence.observe(root);
  expect(toSnapshot(root)).toBeUndefined();
  await persistence.flush();
  expect(save).toHaveBeenCalledWith({});
});

const workspace = "/projects/example";
const sessionId = "00000000-0000-4000-8000-000000000001";
const otherId = "00000000-0000-4000-8000-000000000002";
const attachment = { kind: "file" as const, name: "notes.txt", path: `${workspace}/notes.txt` };
const cleanups: (() => void)[] = [];

// Visible save/reopen journeys live in persistence-finish-workflow.test.tsx. Retain this real
// Root composition for resource contracts without UI controls: debounce, ordered snapshot capture,
// teardown and normalization. Replace only external persistence I/O.
async function harness({ loaded = { state: {}, children: {} } }: { loaded?: StoreSnapshot } = {}) {
  const save = vi.fn<Client["windowState"]["save"]>(async () => undefined);
  const reportError = vi.fn();
  const fixture = createRendererStoreFixture({
    snapshot: loaded,
    client: {
      windowState: { save },
      electron: {
        configureCakeChatOverlay: async () => {},
        configureScreenCapture: async () => {},
      },
      dictation: { release: async () => {}, prepare: async () => {} },
    },
    flushWindowState: () => persistence.flush(),
  });
  const persistence = new WindowStatePersistence(fixture.client, reportError);
  const { root } = fixture;
  const session = root.sessionRegistry.pendingSessions.prepareStaged(workspace, sessionId);
  const draft = session.conversationSessionStore.composerStore.draftStore;
  if (!draft.text) draft.setText("unsent request");
  if (!draft.attachments.length) draft.attachments.push(attachment);
  if (!root.sessionLayoutStore.focusedSessionId)
    root.navigationStore.selectProjectSession(sessionId);
  root.projectWorkbenchStore.showLoadedSession(sessionId);
  // Observe persistence after selected-chat startup establishes its baseline; exact
  // metadata lookup is asynchronous and independent of passive catalog hydration.
  await root.cakeChatCollectionStore.initialize();
  persistence.observe(root);
  cleanups.push(() => {
    persistence[Symbol.dispose]();
    fixture[Symbol.dispose]();
  });
  const expected = (): JsonValue => JSON.parse(JSON.stringify(toSnapshot(root)));
  return { root, draft, models: fixture.models, save, reportError, persistence, expected };
}

function deferredSave() {
  let resolve: () => void = () => {
    throw new Error("Save control not initialized");
  };
  let reject: (error: Error) => void = () => {
    throw new Error("Save control not initialized");
  };
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

class NormalizationStore extends Store {
  @snapshot value = {
    absent: undefined,
    numbers: [undefined, NaN, Infinity, -Infinity],
    date: new Date("2026-01-01T00:00:00.000Z"),
  };
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("WindowStatePersistence", () => {
  it("round-trips parked session preferences and drafts without opening them to save", async () => {
    const untouchedId = "untouched";
    const removedId = "removed";
    const openedId = "opened";
    let snapshot: StoreSnapshot | undefined;
    {
      using fixture = createRendererStoreFixture();
      for (const id of [untouchedId, removedId, openedId]) {
        const session = fixture.root.sessionRegistry.load(id, workspace);
        session.showPresentation("vscode");
        session.toggleWorkspaceChatSidebar();
        session.conversationSessionStore.composerStore.draftStore.setText(`draft for ${id}`);
      }
      snapshot = toSnapshot(fixture.root);
    }

    const save = vi.fn<Client["windowState"]["save"]>(async () => undefined);
    const reportError = vi.fn();
    using fixture = createRendererStoreFixture({ snapshot, client: { windowState: { save } } });
    using persistence = new WindowStatePersistence(fixture.client, reportError);
    const registry = fixture.root.sessionRegistry;
    persistence.observe(fixture.root);
    expect(registry.sessions).toEqual([]);
    registry.removeSession(removedId);
    const opened = registry.findSession(openedId)!;
    const draft = opened.conversationSessionStore.composerStore.draftStore;
    expect(draft.text).toBe(`draft for ${openedId}`);
    expect(opened.presentationMode).toBe("vscode");
    expect(opened.workspaceChatSidebarVisible).toBe(false);
    draft.setText("edited after opening");
    await persistence.flush();
    expect(reportError).not.toHaveBeenCalled();
    expect(registry.sessions).toEqual([opened]);
    const persisted = save.mock.calls[0]![0] as StoreSnapshot;
    expect(persisted.children?.sessionRegistry).toMatchObject({
      children: { sessions: [{ key: untouchedId }, { key: openedId }] },
    });
    expect(JSON.stringify(persisted)).not.toContain("parkedSessions");
    expect(JSON.stringify(persisted)).not.toContain(removedId);

    using reopened = createRendererStoreFixture({ snapshot: persisted });
    expect(reopened.root.sessionRegistry.sessions).toEqual([]);
    const untouched = reopened.root.sessionRegistry.findSession(untouchedId)!;
    expect(untouched.presentationMode).toBe("vscode");
    expect(untouched.workspaceChatSidebarVisible).toBe(false);
    expect(untouched.conversationSessionStore.composerStore.draftStore.text).toBe(
      `draft for ${untouchedId}`,
    );
    expect(
      reopened.root.sessionRegistry.findSession(openedId)?.conversationSessionStore.composerStore
        .draftStore.text,
    ).toBe("edited after opening");
    expect(reopened.root.sessionRegistry.findSession(removedId)).toBeUndefined();
  });

  it("persists an unfinished fork's source rather than a made-up backend identity", async () => {
    const h = await harness();
    const preview = h.root.sessionRegistry.prepareForkPreview(sessionId, "entry", "Source");
    h.root.navigationStore.selectProjectSession(preview.sessionId);
    h.root.projectWorkbenchStore.showLoadedSession(preview.sessionId);
    h.root.appShellStore.recordConversationInteraction({
      kind: "project-session",
      sessionId: preview.sessionId,
    });
    expect(h.root.appShellStore.recentVisits[0]?.sessionId).toBe(preview.sessionId);
    await h.persistence.flush();
    const persisted = h.save.mock.calls.at(-1)![0];
    expect(persisted).toMatchObject({
      children: {
        appShellStore: {
          state: {
            recentVisits: [{ sessionId }],
            lastInteractedConversation: { kind: "project-session", sessionId },
          },
        },
        sessionRegistry: { state: { targets: [{ sessionId, workspacePath: workspace }] } },
        sessionLayoutStore: {
          state: { history: [sessionId, sessionId], historyCursor: 1 },
        },
      },
    });
    expect(JSON.stringify(persisted)).not.toContain(preview.sessionId);
    expect(h.root.sessionLayoutStore.focusedSessionId).toBe(preview.sessionId);
    expect(h.root.sessionRegistry.findSession(preview.sessionId)).toBe(preview);
  });

  it("hydrates once, ignores transient changes, and saves the unchanged JSON-encodable Root payload", async () => {
    vi.useFakeTimers();
    const h = await harness({
      loaded: {
        state: {},
        children: {
          projectCatalogStore: { state: { projectOrder: [workspace] }, children: {} },
        },
      },
    });
    expect(toSnapshot(h.root)?.children?.projectCatalogStore).toMatchObject({
      state: { projectOrder: [workspace] },
    });
    expect(h.save).not.toHaveBeenCalled();
    h.draft.requestFocus();
    h.draft.error = "not persisted";
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.save).not.toHaveBeenCalled();

    h.draft.setText("updated");
    const expected = h.expected();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.save).toHaveBeenCalledExactlyOnceWith(expected);
    const payload = h.save.mock.calls[0]![0];
    expect(payload).not.toHaveProperty("children.appShellStore.state.workspace");
    expect(payload).not.toHaveProperty("children.appShellStore.state.coveringSurface");
    expect(Schema.decodeUnknownSync(Schema.Json)(payload)).toEqual(payload);
    expect(JSON.parse(JSON.stringify(payload))).toEqual(payload);
    expect(payload).toMatchObject({
      children: {
        appShellStore: { state: { navigationVersion: 4 } },
        sessionLayoutStore: { state: { history: [sessionId], historyCursor: 0 } },
        sessionRegistry: {
          children: {
            sessions: [
              {
                key: sessionId,
                children: {
                  conversationSessionStore: {
                    children: {
                      composerStore: {
                        children: {
                          draftStore: { state: { text: "updated", attachments: [attachment] } },
                        },
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      },
    });
  });

  it("debounces to the latest payload and flushes a later burst without a duplicate timer save", async () => {
    vi.useFakeTimers();
    const h = await harness();
    h.draft.setText("first");
    await vi.advanceTimersByTimeAsync(1_999);
    expect(h.save).not.toHaveBeenCalled();
    h.root.navigationStore.showEmptyWorkbench();
    h.draft.setText("latest");
    h.draft.attachments.push({
      ...attachment,
      name: "second.txt",
      path: `${workspace}/second.txt`,
    });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(h.save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.save).toHaveBeenCalledExactlyOnceWith(h.expected());

    h.draft.setText("immediate first");
    await vi.advanceTimersByTimeAsync(100);
    h.draft.setText("immediate latest");
    await h.persistence.flush();
    expect(h.save).toHaveBeenLastCalledWith(h.expected());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.save).toHaveBeenCalledTimes(2);
  });

  it("saves nothing for activity that changes no saved state", async () => {
    vi.useFakeTimers();
    const h = await harness();
    h.root.appShellStore.recordConversationInteraction({ kind: "project-session", sessionId });
    await h.persistence.flush();
    expect(h.save).toHaveBeenCalledOnce();
    for (let event = 0; event < 20; event++) {
      h.root.appShellStore.recordConversationInteraction({ kind: "project-session", sessionId });
      h.draft.setText(`${h.draft.text} `);
      h.draft.setText(h.draft.text.trimEnd());
      await vi.advanceTimersByTimeAsync(1_000);
    }
    await vi.advanceTimersByTimeAsync(10_000);
    await h.persistence.flush();
    expect(h.save).toHaveBeenCalledOnce();
  });

  it("saves within five seconds while changes keep arriving", async () => {
    vi.useFakeTimers();
    const h = await harness();
    for (let typed = 0; typed < 9; typed++) {
      h.draft.setText(`typing ${typed}`);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(h.save).not.toHaveBeenCalled();
    h.draft.setText("typing 9");
    const expected = h.expected();
    await vi.advanceTimersByTimeAsync(500);
    expect(h.save).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it("saves the same state again when its first save failed", async () => {
    const h = await harness();
    h.save.mockRejectedValueOnce(new Error("disk unavailable"));
    await expect(h.persistence.flush()).rejects.toThrow("disk unavailable");
    await h.persistence.flush();
    expect(h.save).toHaveBeenCalledTimes(2);
  });

  it("sends unsaved changes before the page unloads, and only those", async () => {
    vi.useFakeTimers();
    const h = await harness();
    h.draft.setText("typed just before a reload");
    const expected = h.expected();
    h.persistence.saveBeforeUnload();
    h.persistence[Symbol.dispose]();
    expect(h.save).toHaveBeenCalledExactlyOnceWith(expected);

    const idle = await harness();
    idle.persistence.saveBeforeUnload();
    expect(idle.save).not.toHaveBeenCalled();
  });

  it.each(["debounce", "flush", "newer edit"])(
    "hands off the latest snapshot behind an in-flight save: %s",
    async (mode) => {
      vi.useFakeTimers();
      const h = await harness();
      const first = deferredSave();
      h.save.mockImplementationOnce(() => first.promise);
      h.draft.setText("A");
      const a = h.persistence.flush();
      await Promise.resolve();
      h.draft.setText("B");
      const b = mode === "flush" ? h.persistence.flush() : undefined;
      if (!b) await vi.advanceTimersByTimeAsync(2000);
      expect(h.save).toHaveBeenCalledOnce();
      if (mode === "newer edit") h.draft.setText("C");
      const latest = h.expected();
      h.persistence.saveBeforeUnload();
      h.persistence[Symbol.dispose]();
      expect(h.save).toHaveBeenCalledTimes(2);
      expect(h.save).toHaveBeenLastCalledWith(latest);
      first.resolve();
      await Promise.all([a, b]);
      await vi.runAllTimersAsync();
      expect(h.save).toHaveBeenCalledTimes(2);
    },
  );

  it("rejects a queued checkpoint when its shutdown handoff failed", async () => {
    const h = await harness();
    const first = deferredSave();
    h.save
      .mockImplementationOnce(() => first.promise)
      .mockRejectedValueOnce(new Error("Shutdown write failed"));
    const earlier = h.persistence.flush();
    await Promise.resolve();
    h.draft.setText("B");
    const queued = h.persistence.flush();
    h.persistence.saveBeforeUnload();
    h.persistence[Symbol.dispose]();
    first.resolve();
    await earlier;
    await expect(queued).rejects.toThrow("Shutdown write failed");
    expect(h.save).toHaveBeenCalledTimes(2);
  });

  it("omits visited sessions that have nothing of their own to restore", async () => {
    const save = vi.fn<Client["windowState"]["save"]>(async () => undefined);
    using fixture = createRendererStoreFixture({ client: { windowState: { save } } });
    using persistence = new WindowStatePersistence(fixture.client, vi.fn());
    persistence.observe(fixture.root);
    const registry = fixture.root.sessionRegistry;
    for (const id of ["visited", "drafted", "arranged"]) registry.load(id, workspace);
    registry
      .findSession("drafted")!
      .conversationSessionStore.composerStore.draftStore.setText("unsent");
    registry.findSession("arranged")!.toggleWorkspaceChatSidebar();
    await persistence.flush();
    const saved = save.mock.calls[0]![0] as StoreSnapshot;
    expect(saved.children?.sessionRegistry).toMatchObject({
      state: {
        targets: ["visited", "drafted", "arranged"].map((id) => ({ sessionId: id })),
      },
      children: { sessions: [{ key: "drafted" }, { key: "arranged" }] },
    });
    using reopened = createRendererStoreFixture({ snapshot: saved });
    const visited = reopened.root.sessionRegistry.findSession("visited")!;
    expect(toSnapshot(visited)).toEqual(toSnapshot(registry.findSession("visited")!));
  });

  it("captures queued snapshots before earlier saves finish and writes them in order despite a failure", async () => {
    vi.useFakeTimers();
    const h = await harness();
    const firstSave = deferredSave();
    h.save.mockImplementationOnce(() => firstSave.promise);
    h.draft.setText("first");
    const firstPayload = h.expected();
    const firstFlush = h.persistence.flush();
    await Promise.resolve();
    expect(h.save).toHaveBeenCalledExactlyOnceWith(firstPayload);

    h.draft.setText("second");
    const secondPayload = h.expected();
    const secondFlush = h.persistence.flush();
    h.draft.setText("third");
    h.draft.attachments.splice(0, 1);
    const thirdPayload = h.expected();
    const thirdFlush = h.persistence.flush();
    expect(h.save).toHaveBeenCalledOnce();
    const failure = new Error("disk unavailable");
    firstSave.reject(failure);
    await expect(firstFlush).rejects.toBe(failure);
    await Promise.all([secondFlush, thirdFlush]);
    expect(h.reportError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(h.save.mock.calls.map(([payload]) => payload)).toEqual([
      firstPayload,
      secondPayload,
      thirdPayload,
    ]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.save).toHaveBeenCalledTimes(3);
  });

  it("disposal stops timer and queued saves without canceling an already-started save", async () => {
    vi.useFakeTimers();
    const h = await harness();
    const firstSave = deferredSave();
    h.save.mockImplementationOnce(() => firstSave.promise);
    h.draft.setText("first");
    const firstFlush = h.persistence.flush();
    await Promise.resolve();
    expect(h.save).toHaveBeenCalledOnce();
    h.draft.setText("queued");
    const queuedFlush = h.persistence.flush();
    h.draft.setText("debounced");
    h.persistence[Symbol.dispose]();
    h.persistence[Symbol.dispose]();
    h.draft.setText("after disposal");
    firstSave.resolve();
    await firstFlush;
    await expect(queuedFlush).rejects.toThrow(/closed/);
    await expect(h.persistence.flush()).rejects.toThrow(/unavailable/);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.save).toHaveBeenCalledOnce();
    expect(h.reportError).not.toHaveBeenCalled();
  });

  it("reports save failures and preserves later queued saves", async () => {
    vi.useFakeTimers();
    const h = await harness();
    const firstSave = deferredSave();
    h.save.mockImplementationOnce(() => firstSave.promise);
    h.draft.setText("first");
    const firstFlush = h.persistence.flush();
    await Promise.resolve();
    h.draft.setText("second");
    const secondFlush = h.persistence.flush();
    const failure = new Error("disk unavailable");
    firstSave.reject(failure);
    await expect(firstFlush).rejects.toBe(failure);
    await secondFlush;
    expect(h.reportError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(h.save).toHaveBeenLastCalledWith(h.expected());
    expect(h.save).toHaveBeenCalledTimes(2);
  });

  it("persists focused conversation visits and unsent data", async () => {
    const h = await harness();
    h.root.sessionRegistry.load(otherId, workspace);
    h.root.sessionLayoutStore.ensureSession(otherId);
    await h.persistence.flush();
    const payload = h.save.mock.calls[0]![0];
    expect(payload).toMatchObject({
      children: {
        sessionRegistry: {
          state: { targets: [{ sessionId }, { sessionId: otherId }] },
          children: {
            sessions: [{ key: sessionId }],
            pendingSessions: {
              state: { lifecycleVersion: 1, sessionsById: { [sessionId]: { phase: "staged" } } },
              children: { conversations: [{ key: sessionId }] },
            },
          },
        },
      },
    });
    const snapshot = toSnapshot(h.root);
    const restored = await harness({ loaded: snapshot });
    expect(restored.root.sessionLayoutStore.focusedSessionId).toBe(otherId);
    expect(restored.draft.text).toBe("unsent request");
    expect(restored.draft.attachments.slice()).toEqual([attachment]);
  });

  it("restores every window settings owner from the saved JSON without overwriting preferences with defaults", async () => {
    vi.useFakeTimers();
    const h = await harness();
    const settings = h.root.settingsStore;
    settings.appearance.setTheme("dark");
    settings.appearance.setProjectAvatarsEnabled(false);
    settings.appearance.setSessionAvatarsEnabled(false);
    settings.appearance.setSidebarCharactersEnabled(true);
    settings.appearance.setWorkLogViewMode("log");
    settings.appearance.setWorkLogsExpansion("expanded");
    settings.agentNavigation.setEnabled(false);
    const action = settings.hotkeys.definitions[0]!.id;
    settings.hotkeys.clear(action);
    settings.hotkeys.assign("toggle-dictation-mute", "AltRight");
    await settings.cakeChatOverlay.setShortcut("");
    await settings.cakeChatOverlay.setCaptureSelectedText(false);
    h.root.screenCaptureStore.setShortcut("");
    h.root.screenCaptureStore.setMaxDimension(1024);
    expect(h.root.dictationStore.preventAutomaticRefocus).toBe(true);
    h.root.dictationStore.setPreventAutomaticRefocus(false);
    h.root.dictationStore.setDevice("microphone-fixture");
    h.root.dictationStore.setTextProcessingMode("utility");
    await h.root.dictationStore.setEnabled(true);
    h.root.speechSettingsStore.setEnabled(false);
    const preferences = h.root.speechInputSettingsStore;
    preferences.setNumber("speechStartThreshold", 0.8);
    preferences.setNumber("speechContinueThreshold", 0.6);
    preferences.setNumber("minimumSpeechMs", 350);
    preferences.setNumber("prerollMs", 800);
    preferences.setNumber("sendPauseSeconds", 4);
    preferences.setNumber("countdownDelaySeconds", 2);
    preferences.setNumber("maximumUtteranceSeconds", 40);
    preferences.setNumber("interruptionWords", 6);
    preferences.setNumber("interruptionWindowMs", 4000);
    expect(preferences.values.dictationVoiceIds).toBeNull();
    preferences.setDictationVoiceIds(["me"]);
    preferences.setShortCommands(false);
    settings.modelPresets.recordUsage({
      provider: "fixture",
      modelId: "chosen",
      thinkingLevel: "high",
      fastMode: true,
    });
    await h.persistence.flush();
    const saved = h.save.mock.calls.at(-1)![0];
    const restored = await harness({
      loaded: Schema.decodeUnknownSync(storeSnapshotSchema)(saved),
    });
    const restoredSettings = restored.root.settingsStore;
    expect(toSnapshot(restoredSettings)).toEqual(toSnapshot(settings));
    expect(restored.root.speechInputSettingsStore.values).toEqual(preferences.values);
    expect(restored.root.speechSettingsStore.enabled).toBe(false);
    expect(restored.root.dictationStore.preventAutomaticRefocus).toBe(false);
    expect(restored.root.dictationStore.enabled).toBe(true);
    expect(restored.root.dictationStore.phase).toBe("paused");
    expect(restored.root.dictationStore.deviceId).toBe("microphone-fixture");
    expect(restored.root.dictationStore.textProcessingMode).toBe("utility");
    expect(restored.root.screenCaptureStore.shortcut).toBe("");
    expect(restored.root.screenCaptureStore.maxDimension).toBe(1024);
    expect(restoredSettings.hotkeys.bindingFor(action)).toBe("");
    expect(restoredSettings.hotkeys.bindingFor("toggle-dictation-mute")).toBe("AltRight");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(toSnapshot(restoredSettings)).toEqual(toSnapshot(settings));
    preferences.reset();
    settings.hotkeys.resetAll();
    await h.persistence.flush();
    const reset = await harness({
      loaded: Schema.decodeUnknownSync(storeSnapshotSchema)(h.save.mock.calls.at(-1)![0]),
    });
    expect(reset.root.speechInputSettingsStore.values).toEqual({
      ...defaultSpeechInputPreferences,
      dictationVoiceIds: ["me"],
    });
    expect(reset.root.settingsStore.hotkeys.bindingFor(action)).toBe(
      settings.hotkeys.bindingFor(action),
    );
  });

  it("preserves normalization of supported non-JSON snapshot values", async () => {
    const save = vi.fn<Client["windowState"]["save"]>(async () => undefined);
    const root = mount(createStore(NormalizationStore));
    const persistence = new WindowStatePersistence(
      createTestClient({ windowState: { save } }),
      vi.fn(),
    );
    persistence.observe(root);
    cleanups.push(() => {
      persistence[Symbol.dispose]();
      root[Symbol.dispose]();
    });
    await persistence.flush();
    expect(save).toHaveBeenCalledExactlyOnceWith({
      state: { value: { numbers: [null, null, null, null], date: "2026-01-01T00:00:00.000Z" } },
    });
  });
});
