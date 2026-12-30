/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SpeechOutputSettings } from "../../../src/contracts/speech/speech-output-data";
import type { Client } from "../../../src/renderer/client/Client";
import { SettingsSpeechSection } from "../../../src/renderer/components/settings-speech-section";
import { localSpeechState, speechOutputSettings } from "../../helpers/speech-output";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

function fixture(state: Parameters<typeof localSpeechState>[0] = {}) {
  let authority = speechOutputSettings(localSpeechState(state));
  const publishLocal = (change: Partial<SpeechOutputSettings["localModel"]>) =>
    publish({ ...authority, localModel: { ...authority.localModel, ...change } });
  const model = (installed: boolean) =>
    authority.localModel.model && { model: { ...authority.localModel.model, installed } };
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
    publishLocal({ installing: false, ...model(true) });
  });
  const setSpeed = vi.fn(async (speed: number) =>
    publish({ ...authority, speed, localModel: { ...authority.localModel, speed } }),
  );
  const removeLocal = vi.fn(async () => publishLocal({ ...model(false) }));
  const removeOldDownloads = vi.fn(async () => publishLocal({ oldDownloads: [] }));
  const selectVoice = vi.fn(async (voice: string | null) => {
    if (voice && authority.localModel.voices.some(({ id }) => id === voice))
      publishLocal({ voice });
  });
  const synthesize = vi.fn<Client["speechOutput"]["synthesize"]>(async (_request, consume) =>
    consume({ encoding: "pcm_s16le", sampleRate: 24_000, pcm: "AAAA" }),
  );
  const playback = {
    start: vi.fn(async () => {}),
    enqueue: vi.fn(async () => {}),
    // Ends when it is stopped, as real playback of a longer example does.
    drain: vi.fn(
      (signal: AbortSignal) =>
        new Promise<void>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("Stopped"))),
        ),
    ),
    stop: vi.fn(),
  };
  const downloadVoice = vi.fn(async () => {});
  const rootFixture = createRendererStoreFixture({
    client: {
      speechOutput: {
        getSettings: async () => authority,
        setSpeed,
        installLocal,
        removeLocal,
        removeOldDownloads,
        selectVoice,
        downloadVoice,
        synthesize,
      },
    },
    speechPlayback: playback,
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
    removeOldDownloads,
    selectVoice,
    downloadVoice,
    synthesize,
    playback,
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
    await f.user.click(screen.getByRole("button", { name: "Download Phonon (134 MB)" }));
    await screen.findByText("Downloading Phonon… 50.0 / 134 MB");
    expect(f.installLocal).toHaveBeenCalledTimes(1);
    await act(async () => f.finishDownload());
    await screen.findByText("Installed. Runs on this Mac.");
    await f.user.click(await screen.findByRole("button", { name: "Remove Phonon" }));
    await screen.findByRole("button", { name: "Download Phonon (134 MB)" });
    expect(f.removeLocal).toHaveBeenCalledTimes(1);
  });

  it("plays a voice before the user chooses it, and chooses it with another click", async () => {
    using f = fixture({ installed: true });
    await f.user.click(screen.getByRole("button", { name: "Voice" }));
    const picker = screen.getByRole("dialog", { name: "Voices" });
    expect(
      within(picker)
        .getAllByRole("heading")
        .map(({ textContent }) => textContent),
    ).toEqual(["American", "British", "Characters"]);
    expect(within(picker).getByRole("button", { pressed: true }).textContent).toContain("Everly");
    await f.user.click(within(picker).getByRole("button", { name: "Listen to Maeve" }));
    await waitFor(() => expect(f.playback.drain).toHaveBeenCalledTimes(1));
    expect(f.synthesize.mock.calls[0]?.[0]).toEqual({
      text: "Hello, I'm Maeve, and this is how I read your replies.",
      voice: "en_gb_Maeve",
    });
    expect(f.playback.enqueue).toHaveBeenCalledTimes(1);
    expect(f.selectVoice).not.toHaveBeenCalled();
    // Another one stops it.
    await f.user.click(within(picker).getByRole("button", { name: "Listen to Master Aldric" }));
    expect(f.synthesize.mock.calls[0]?.[2]?.signal?.aborted).toBe(true);
    await f.user.click(within(picker).getByRole("button", { name: "Stop" }));
    expect(f.synthesize.mock.calls[1]?.[2]?.signal?.aborted).toBe(true);
    await f.user.click(within(picker).getByRole("button", { name: /^Maeve/ }));
    expect(f.selectVoice).toHaveBeenCalledWith("en_gb_Maeve", expect.any(Object));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Voice" }).textContent).toBe("Maeve");
  });

  it("can choose a voice before Phonon is downloaded, but not listen to it", async () => {
    using f = fixture();
    await f.user.click(screen.getByRole("button", { name: "Voice" }));
    const listen = screen.getByRole("button", {
      name: "Download the voice model to listen to Maeve",
    });
    expect(listen).toHaveProperty("disabled", true);
    await f.user.click(screen.getByRole("button", { name: /^Maeve/ }));
    expect(f.selectVoice).toHaveBeenCalledWith("en_gb_Maeve", expect.any(Object));
  });

  it("chooses a voice of an integration, downloads it and goes back to one of Cake's", async () => {
    using f = fixture({ installed: true });
    const ada = {
      id: "example.voice/ada",
      name: "Ada",
      integration: "Example",
      language: "English",
      installed: false,
      totalBytes: 1_115_817_280,
    };
    const publish = f.publishVoices;
    act(() => publish({ selected: null, voices: [ada] }));
    const choice = screen.getByRole("button", { name: "Voice" });
    await f.user.click(choice);
    await f.user.click(screen.getByRole("button", { name: /^Ada/ }));
    expect(f.selectVoice).toHaveBeenCalledWith(ada.id, expect.any(Object));
    act(() => publish({ selected: ada.id, voices: [ada] }));
    expect(choice.textContent).toBe("Ada");
    expect(screen.queryByText(/Phonon/)).toBeNull();
    await f.user.click(screen.getByRole("button", { name: "Download Example (1,116 MB)" }));
    expect(f.downloadVoice).toHaveBeenCalledWith(ada.id, expect.any(Object));
    act(() => publish({ selected: ada.id, voices: [{ ...ada, installed: true }] }));
    expect(screen.getByRole("button", { name: "Remove Example" })).toBeDefined();
    await f.user.click(choice);
    await f.user.click(screen.getByRole("button", { name: /^Everly/ }));
    expect(f.selectVoice).toHaveBeenLastCalledWith("en_us_Everly", expect.any(Object));
    // Its integration is gone. The choice stays visible instead of another voice speaking.
    act(() => publish({ selected: ada.id, voices: [] }));
    expect(screen.getByText(/The chosen voice is not available/)).toBeDefined();
    expect(choice.textContent).toBe("Unavailable voice");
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
    using _ = fixture({ engine: null });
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

  it("says that Cake can't speak without Phonon, and deletes the downloads it no longer uses", async () => {
    using f = fixture({
      oldDownloads: [
        { name: "Pocket TTS", bytes: 369_779_063 },
        { name: "ZONOS3", bytes: 1_115_817_280 },
      ],
    });
    screen.getByText("Not downloaded. Cake can't speak until you download Phonon.");
    screen.getByRole("button", { name: "Download Phonon (134 MB)" });
    screen.getByText("Pocket TTS and ZONOS3. Cake no longer uses them.");
    await f.user.click(screen.getByRole("button", { name: "Delete (1,486 MB)" }));
    await waitFor(() => expect(screen.queryByText("Old voice downloads")).toBeNull());
    expect(f.removeOldDownloads).toHaveBeenCalledTimes(1);
  });

  it("offers only Pocket TTS on macOS 14", async () => {
    using f = fixture({ engine: "pocket-tts" });
    await screen.findByRole("button", { name: "Download Pocket TTS (370 MB)" });
    expect(screen.queryByText(/Phonon/)).toBeNull();
    expect(screen.queryByText("Voice")).toBeNull();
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
