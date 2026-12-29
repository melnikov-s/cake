import { access, constants, rm } from "node:fs/promises";
import { join } from "node:path";
import type { CakeVoiceIntegration } from "../../../integration-sdk";
import { downloadZonos3, zonos3Bytes, zonos3Installed } from "./zonos3-model";
import { ZONOS3_SAMPLE_RATE, Zonos3Server } from "./zonos3-server";

const IDLE_MS = 5 * 60_000;

/** ZONOS3-Mini, through the same interface as any integration's voice. `directory` holds the
 * bundled server. The model takes about 1.6 GB of memory, so it is only loaded to speak. */
export function zonos3Voice(directory: string, idleMs = IDLE_MS): CakeVoiceIntegration {
  let dataDir = "";
  let server: Zonos3Server | undefined;
  let speaking = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const model = () => join(dataDir, "model");
  const release = () => {
    clearTimeout(idle);
    server?.close();
    server = undefined;
  };
  const bundled = () =>
    access(join(directory, "zonos3-server"), constants.X_OK).then(
      () => true,
      () => false,
    );
  return {
    id: "cake.zonos3",
    name: "ZONOS3-Mini",
    initialize(host) {
      dataDir = host.dataDir;
    },
    voices: {
      list: async () => [
        {
          id: "savannah",
          name: "Savannah",
          language: "English",
          download: { bytes: zonos3Bytes, installed: await zonos3Installed(model()) },
          ...((await bundled())
            ? null
            : { unavailable: "This build of Cake does not include ZONOS3. Update Cake." }),
        },
      ],
      async *speak({ text, signal }) {
        clearTimeout(idle);
        speaking++;
        try {
          if (!server || server.closed) server = new Zonos3Server(directory, model());
          for await (const samples of server.speak(text, signal))
            yield { samples, sampleRate: ZONOS3_SAMPLE_RATE };
        } catch (error) {
          // A failed server may never recover. An interrupted one is fine and stays warm.
          if (!signal.aborted) release();
          throw error;
        } finally {
          if (--speaking === 0) {
            clearTimeout(idle);
            idle = setTimeout(release, idleMs);
          }
        }
      },
      download: ({ signal, progress }) => downloadZonos3(dataDir, model(), signal, progress),
      async remove() {
        release();
        await rm(model(), { recursive: true, force: true });
      },
    },
    async dispose() {
      release();
    },
  };
}
