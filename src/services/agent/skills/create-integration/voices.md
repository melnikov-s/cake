# Voices

Read this only if your integration adds voices that Cake speaks with, in voice mode and in read-aloud widgets. The types are `IntegrationVoices` and `CakeVoiceIntegration` in [integration-sdk.ts](integration-sdk.ts).

Set `voices` on your `CakeIntegration`. For voices without an agent, default-export a `CakeVoiceIntegration`: an `id`, a `name` and `voices`, without `open`. Cake then offers no sessions for it.

```ts
import type { CakeVoiceIntegration } from "./integration-sdk";

const integration: CakeVoiceIntegration = {
  id: "example.voice",
  name: "Example",
  voices: {
    list: async () => [{ id: "ada", name: "Ada", language: "English" }],
    async *speak({ voice, text, signal }) {
      const response = await fetch("http://127.0.0.1:8000/speak", {
        method: "POST",
        body: JSON.stringify({ voice, text }),
        signal,
      });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      let rest = Buffer.alloc(0);
      for await (const bytes of response.body) {
        const data = Buffer.concat([rest, bytes]);
        const samples = new Int16Array(Math.floor(data.length / 2));
        for (let i = 0; i < samples.length; i++) samples[i] = data.readInt16LE(i * 2);
        rest = data.subarray(samples.length * 2);
        yield { samples, sampleRate: 24_000 };
      }
    },
  },
};
export default integration;
```

- **Stream.** Yield audio as soon as there is some. Cake plays it while you make the rest, and shows an error if the first audio takes over 60 seconds or a later part over 15.
- **Stop.** When the user interrupts, `signal` aborts and Cake drops what you still yield. End the actual work too.
- **Speed.** Cake applies the user's speaking speed.
- **Fail with a reason.** Throw a short sentence. Cake shows it and never lets another voice speak instead.
- **Downloads.** For a model that the user downloads first, set `download: { bytes, installed }` on the voice and implement `download` and `remove`. Settings shows the progress. Keep the files in `dataDir`, which `initialize` receives.
- **Memory.** Load a model on the first `speak`, and release it after some minutes without one and in `dispose`.

The user chooses the voice in **Settings → Voice & Dictation → Speech output**. Agents use `settings.speech.update` with `{"action":"voice","voice":"example.voice/ada"}`. Voices of installed integrations are not available while the desktop is connected to a remote Cake.
