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
  let authority = speechOutputSettings({
    keyConfigured: true,
    voiceId: "cloud-voice",
    speed: 1.1,
    voices: [{ id: "cloud-voice", name: "Saved cloud voice" }],
    localModel: localSpeechState({ engines, installed }),
  });
  let cloud = authority;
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
  const setProvider = vi.fn(async (provider: "elevenlabs" | "local") => {
    const localModel = { ...authority.localModel, selected: provider === "local" };
    publish(
      provider === "local"
        ? {
            ...authority,
            provider,
            modelId: "phonon-31m-en",
            voiceId: "en_us_Everly",
            speed: localModel.speed,
            voices: [{ id: "en_us_Everly", name: "Everly" }],
            localModel,
          }
        : { ...cloud, localModel },
    );
  });
  const setSpeed = vi.fn(async (speed: number) => {
    if (authority.provider === "local")
      publish({ ...authority, speed, localModel: { ...authority.localModel, speed } });
    else {
      cloud = { ...cloud, speed };
      publish({ ...authority, speed });
    }
  });
  const removeLocal = vi.fn(async (engine: LocalSpeechEngine) =>
    publish({
      ...authority,
      localModel: { ...authority.localModel, models: withInstalled(authority, engine, false) },
    }),
  );
  const rootFixture = createRendererStoreFixture({
    client: { speechOutput: { setProvider, setSpeed, installLocal, removeLocal } },
  });
  const { root } = rootFixture;
  root.speechSettingsStore.applySettings(authority);
  const view = render(<SettingsSpeechSection speech={root.speechSettingsStore} />);
  const user = userEvent.setup();
  return {
    root,
    user,
    setProvider,
    setSpeed,
    installLocal,
    removeLocal,
    cancelled,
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
  it("selects one local model, downloads it with progress, removes it, and preserves cloud preferences", async () => {
    using f = fixture();
    expect(f.installLocal).not.toHaveBeenCalled();
    await f.user.selectOptions(screen.getByLabelText("Speech provider"), "local");
    const download = await screen.findByRole("button", { name: "Download Phonon (134 MB)" });
    expect(screen.getByText(/Needs no API key/)).toBeDefined();
    expect((screen.getByRole("slider", { name: "Speaking speed" }) as HTMLInputElement).value).toBe(
      "1",
    );
    await f.user.click(download);
    await screen.findByText("Downloading Phonon… 50.0 / 134 MB");
    expect(f.installLocal).toHaveBeenCalledTimes(1);
    await act(async () => f.finishDownload());
    await screen.findByText(/^Installed\./);
    await f.user.selectOptions(screen.getByLabelText("Speech provider"), "elevenlabs");
    await screen.findByText("Saved cloud voice");
    expect((screen.getByLabelText("Voice") as HTMLSelectElement).value).toBe("cloud-voice");
    expect(screen.getByText("1.10×")).toBeDefined();
    await f.user.selectOptions(screen.getByLabelText("Speech provider"), "local");
    await f.user.click(await screen.findByRole("button", { name: "Remove Phonon" }));
    await screen.findByRole("button", { name: "Download Phonon (134 MB)" });
    expect(f.removeLocal).toHaveBeenCalledTimes(1);
  });

  it("remembers distinct provider speeds and clears an uncommitted draft on provider changes", async () => {
    using f = fixture();
    const provider = screen.getByLabelText("Speech provider");
    const slider = screen.getByRole("slider", { name: "Speaking speed" }) as HTMLInputElement;
    expect(slider.max).toBe("1.2");
    await f.user.selectOptions(provider, "local");
    expect(slider.max).toBe("2");
    fireEvent.change(slider, { target: { value: "1.75" } });
    fireEvent.pointerUp(slider);
    await waitFor(() => expect(f.setSpeed).toHaveBeenCalledWith(1.75, expect.any(Object)));
    await f.user.selectOptions(provider, "elevenlabs");
    expect(slider.value).toBe("1.1");
    expect(slider.max).toBe("1.2");
    fireEvent.change(slider, { target: { value: "1.2" } });
    fireEvent.pointerUp(slider);
    await waitFor(() => expect(f.setSpeed).toHaveBeenCalledWith(1.2, expect.any(Object)));
    await f.user.selectOptions(provider, "local");
    expect(slider.value).toBe("1.75");
    fireEvent.change(slider, { target: { value: "2" } });
    await f.user.selectOptions(provider, "elevenlabs");
    expect(slider.value).toBe("1.2");
    await f.user.selectOptions(provider, "local");
    expect(slider.value).toBe("1.75");
  });

  it("cancels an explicit download, retains no installed state, and allows a clean retry", async () => {
    using f = fixture();
    await f.user.selectOptions(screen.getByLabelText("Speech provider"), "local");
    await f.user.click(await screen.findByRole("button", { name: /Download Phonon/ }));
    await f.user.click(await screen.findByRole("button", { name: "Cancel download" }));
    await screen.findByRole("button", { name: /Download Phonon/ });
    expect(f.cancelled).toHaveBeenCalledTimes(1);
    await f.user.click(screen.getByRole("button", { name: /Download Phonon/ }));
    await act(async () => f.finishDownload());
    await screen.findByText(/^Installed\./);
    expect(f.installLocal).toHaveBeenCalledTimes(2);
  });

  it("keeps cloud speech usable on platforms that cannot run local speech", async () => {
    using f = fixture({ engines: [] });
    expect(
      (screen.getByRole("option", { name: "Local voice (on this Mac)" }) as HTMLOptionElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByText(/Local output requires Apple Silicon/)).toBeDefined();
    expect(screen.getByLabelText("ElevenLabs API key")).toBeDefined();
    expect(f.setProvider).not.toHaveBeenCalled();
  });

  it("disposal cancels a pending model download", async () => {
    const f = fixture();
    await f.user.selectOptions(screen.getByLabelText("Speech provider"), "local");
    await f.user.click(await screen.findByRole("button", { name: /Download Phonon/ }));
    f[Symbol.dispose]();
    await waitFor(() => expect(f.cancelled).toHaveBeenCalledTimes(1));
  });

  it("moves from an installed Pocket TTS to Phonon and offers to remove the old model", async () => {
    using f = fixture({ installed: ["pocket-tts"] });
    await f.user.selectOptions(screen.getByLabelText("Speech provider"), "local");
    await screen.findByText("Cake's new local voice. Pocket TTS speaks until you download it.");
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
    await f.user.selectOptions(screen.getByLabelText("Speech provider"), "local");
    await screen.findByRole("button", { name: "Download Pocket TTS (370 MB)" });
    expect(screen.queryByText(/Phonon/)).toBeNull();
  });

  it("says that a complete download is starting for the first time", async () => {
    using f = fixture();
    await f.user.selectOptions(screen.getByLabelText("Speech provider"), "local");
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
