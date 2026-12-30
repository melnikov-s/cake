/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocalSpeechEngine } from "../../../src/contracts/speech/local-speech-data";
import type { SpeechOutputSettings } from "../../../src/contracts/speech/speech-output-data";
import { SettingsSpeechSection } from "../../../src/renderer/components/settings-speech-section";
import { localSpeechState, speechOutputSettings } from "../../helpers/speech-output";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

const both = ["phonon", "pocket-tts"] as const;

function fixture({
  engines = both,
  installed = [],
}: { engines?: readonly LocalSpeechEngine[]; installed?: readonly LocalSpeechEngine[] } = {}) {
  const withInstalled = (
    settings: SpeechOutputSettings,
    engine: LocalSpeechEngine,
    value: boolean,
  ) =>
    settings.localModel.models.map((model) =>
      model.engine === engine ? { ...model, installed: value } : model,
    );
  let authority = speechOutputSettings(localSpeechState({ engines, installed }));
  let download: { signal: AbortSignal; finish: () => void } | undefined;
  const cancelled = vi.fn();
  const publish = (next: SpeechOutputSettings) => {
    authority = next;
    // Like the real settings event stream, a disposed window no longer receives updates.
    if (!root.signal.aborted) root.speechSettingsStore.applySettings(next);
  };
  const installLocal = vi.fn(async (options?: { signal?: AbortSignal }) => {
    if (!options?.signal) throw new Error("Missing cancellation signal");
    const signal = options.signal;
    publish({
      ...authority,
      localModel: { ...authority.localModel, installing: true, downloadedBytes: 50_000_000 },
    });
    await new Promise<void>((resolve, reject) => {
      download = { signal, finish: resolve };
      signal.addEventListener(
        "abort",
        () => {
          cancelled();
          publish({
            ...authority,
            localModel: { ...authority.localModel, installing: false },
          });
          reject(new Error("Cancelled"));
        },
        { once: true },
      );
    });
    publish({
      ...authority,
      localModel: {
        ...authority.localModel,
        installing: false,
        models: withInstalled(authority, engines[0] ?? "phonon", true),
      },
    });
  });
  const setSpeed = vi.fn(async (speed: number) =>
    publish({ ...authority, speed, localModel: { ...authority.localModel, speed } }),
  );
  const removeLocal = vi.fn(async (engine: LocalSpeechEngine) =>
    publish({
      ...authority,
      localModel: { ...authority.localModel, models: withInstalled(authority, engine, false) },
    }),
  );
  const selectVoice = vi.fn(async () => {});
  const downloadVoice = vi.fn(async () => {});
  const rootFixture = createRendererStoreFixture({
    client: {
      speechOutput: {
        getSettings: async () => authority,
        setSpeed,
        installLocal,
        removeLocal,
        selectVoice,
        downloadVoice,
      },
    },
  });
  const { root } = rootFixture;
  root.speechSettingsStore.applySettings(authority);
  const view = render(<SettingsSpeechSection speech={root.speechSettingsStore} />);
  const user = userEvent.setup();
  return {
    root,
    user,
    setSpeed,
    installLocal,
    removeLocal,
    selectVoice,
    downloadVoice,
    cancelled,
    publishVoices: (voices: SpeechOutputSettings["voices"]) => publish({ ...authority, voices }),
    finishDownload() {
      if (!download) throw new Error("No active download");
      download.finish();
    },
    [Symbol.dispose]() {
      view.unmount();
      rootFixture[Symbol.dispose]();
    },
  };
}

describe("local speech settings", () => {
  it("downloads the voice with progress and removes it, without a choice of provider", async () => {
    using f = fixture();
    expect(f.installLocal).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Phonon, English, Everly voice")).toBeDefined();
    await f.user.click(screen.getByRole("button", { name: "Download Phonon (134 MB)" }));
    await screen.findByText("Downloading Phonon… 50.0 / 134 MB");
    expect(f.installLocal).toHaveBeenCalledTimes(1);
    await act(async () => f.finishDownload());
    await screen.findByText("Installed. Runs on this Mac.");
    await f.user.click(await screen.findByRole("button", { name: "Remove Phonon" }));
    await screen.findByRole("button", { name: "Download Phonon (134 MB)" });
    expect(f.removeLocal).toHaveBeenCalledTimes(1);
  });

  it("chooses another voice, downloads it and goes back to the default one", async () => {
    using f = fixture({ installed: ["phonon"] });
    const zonos = {
      id: "cake.zonos3/savannah",
      name: "Savannah",
      integration: "ZONOS3-Mini",
      language: "English",
      installed: false,
      totalBytes: 1_115_817_280,
    };
    const publish = f.publishVoices;
    act(() => publish({ selected: null, voices: [zonos] }));
    const choice = screen.getByRole("combobox", { name: "Voice" });
    await f.user.selectOptions(choice, "ZONOS3-Mini, Savannah");
    expect(f.selectVoice).toHaveBeenCalledWith(zonos.id, expect.any(Object));
    act(() => publish({ selected: zonos.id, voices: [zonos] }));
    expect(screen.queryByText(/Phonon, English/)).toBeNull();
    await f.user.click(screen.getByRole("button", { name: "Download ZONOS3-Mini (1,116 MB)" }));
    expect(f.downloadVoice).toHaveBeenCalledWith(zonos.id, expect.any(Object));
    act(() => publish({ selected: zonos.id, voices: [{ ...zonos, installed: true }] }));
    expect(screen.getByRole("button", { name: "Remove ZONOS3-Mini" })).toBeDefined();
    await f.user.selectOptions(choice, "Phonon, Everly (default)");
    expect(f.selectVoice).toHaveBeenLastCalledWith(null, expect.any(Object));
    // Its integration is gone. The choice stays visible instead of another voice speaking.
    act(() => publish({ selected: zonos.id, voices: [] }));
    expect(screen.getByText(/The chosen voice is not available/)).toBeDefined();
  });

  it("saves the speed and keeps an uncommitted draft through download progress", async () => {
    using f = fixture();
    const slider = screen.getByRole("slider", { name: "Speaking speed" }) as HTMLInputElement;
    expect(slider.value).toBe("1");
    expect(slider.max).toBe("2");
    fireEvent.change(slider, { target: { value: "1.75" } });
    fireEvent.pointerUp(slider);
    await waitFor(() => expect(f.setSpeed).toHaveBeenCalledWith(1.75, expect.any(Object)));
    expect(slider.value).toBe("1.75");
    fireEvent.change(slider, { target: { value: "2" } });
    await f.user.click(screen.getByRole("button", { name: /Download Phonon/ }));
    await screen.findByText("Downloading Phonon… 50.0 / 134 MB");
    expect(slider.value).toBe("2");
    expect(f.setSpeed).toHaveBeenCalledTimes(1);
  });

  it("cancels an explicit download, retains no installed state, and allows a clean retry", async () => {
    using f = fixture();
    await f.user.click(await screen.findByRole("button", { name: /Download Phonon/ }));
    await f.user.click(await screen.findByRole("button", { name: "Cancel download" }));
    await screen.findByRole("button", { name: /Download Phonon/ });
    expect(f.cancelled).toHaveBeenCalledTimes(1);
    await f.user.click(screen.getByRole("button", { name: /Download Phonon/ }));
    await act(async () => f.finishDownload());
    await screen.findByText(/^Installed\./);
    expect(f.installLocal).toHaveBeenCalledTimes(2);
  });

  it("says plainly when this computer cannot run the voices", () => {
    using _ = fixture({ engines: [] });
    expect(
      screen.getByText(
        "This computer cannot speak. Cake's voices need Apple Silicon and macOS 14 or later.",
      ),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: /Download/ })).toBeNull();
  });

  it("disposal cancels a pending model download", async () => {
    const f = fixture();
    await f.user.click(await screen.findByRole("button", { name: /Download Phonon/ }));
    f[Symbol.dispose]();
    await waitFor(() => expect(f.cancelled).toHaveBeenCalledTimes(1));
  });

  it("moves from an installed Pocket TTS to Phonon and offers to remove the old model", async () => {
    using f = fixture({ installed: ["pocket-tts"] });
    await screen.findByText("Cake's new voice. Pocket TTS speaks until you download it.");
    const old = { name: "Remove Pocket TTS (370 MB)" };
    expect(screen.getByRole("button", old)).toHaveProperty("disabled", false);
    await f.user.click(screen.getByRole("button", { name: "Download Phonon (134 MB)" }));
    await screen.findByText("Downloading Phonon… 50.0 / 134 MB");
    expect(screen.getByRole("button", old)).toHaveProperty("disabled", true);
    await act(async () => f.finishDownload());
    await screen.findByText("No longer used. Phonon speaks instead.");
    expect(f.removeLocal).not.toHaveBeenCalled();
    await f.user.click(screen.getByRole("button", old));
    expect(f.removeLocal).toHaveBeenCalledExactlyOnceWith("pocket-tts", expect.any(Object));
    await waitFor(() => expect(screen.queryByText(/Pocket TTS/)).toBeNull());
    expect(screen.getByRole("button", { name: "Remove Phonon" })).toBeDefined();
  });

  it("offers only Pocket TTS on macOS 14", async () => {
    using f = fixture({ engines: ["pocket-tts"] });
    await screen.findByRole("button", { name: "Download Pocket TTS (370 MB)" });
    expect(screen.queryByText(/Phonon/)).toBeNull();
  });

  it("says that a complete download is starting for the first time", async () => {
    using f = fixture();
    const settings = f.root.speechSettingsStore.settings;
    if (!settings) throw new Error("Missing settings");
    act(() =>
      f.root.speechSettingsStore.applySettings({
        ...settings,
        localModel: { ...settings.localModel, installing: true, downloadedBytes: 134_393_711 },
      }),
    );
    await screen.findByText("Starting Phonon for the first time…");
  });
});
