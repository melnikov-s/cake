import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { trackNativeHelper } from "../../diagnostics/native-helpers";
import { zonos3Backbone } from "./zonos3-model";

/** Savannah, an American English voice that comes with ZONOS3's sources. The server derives the ID
 * from the file's place in `voices`. */
const SAVANNAH = "default_de4d191ca7574982";
/** Metal compiles its kernels at the first start on a Mac, which took about 20 seconds. */
const START_LIMIT_MS = 120_000;
export const ZONOS3_SAMPLE_RATE = 44_100;

/** The bundled ZONOS3 server with the model in memory. It listens on this Mac only, on a free port,
 * and answers only requests with this process's random token. */
export class Zonos3Server {
  private readonly process: ChildProcessByStdio<Writable, null, Readable>;
  private readonly tracked: ReturnType<typeof trackNativeHelper>;
  private readonly token = randomBytes(32).toString("hex");
  private readonly address: Promise<string>;
  closed = false;

  constructor(directory: string, model: string) {
    this.process = spawn(
      join(directory, "zonos3-server"),
      [
        zonos3Backbone(model),
        "--host",
        "127.0.0.1",
        "--port",
        "0",
        "--batch",
        "1",
        "--zac-threads",
        "1",
        "--tts-default-voices-dir",
        join(directory, "voices"),
        "--laci-heads",
        `en_us=${join(directory, "zonos3_mini_heads.json")}`,
      ],
      {
        // It exits when its input ends, so it cannot outlive Cake.
        stdio: ["pipe", "ignore", "pipe"],
        env: { ZONOS3_ACCESS_TOKEN: this.token },
      },
    );
    this.tracked = trackNativeHelper(this.process, "Speech");
    this.process.stdin.on("error", () => this.close());
    this.address = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => this.close(), START_LIMIT_MS);
      // Read to the end so that the pipe never fills, but keep nothing: it can hold spoken text.
      createInterface({ input: this.process.stderr }).on("line", (line) => {
        const address = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(line)?.[1];
        if (!address) return;
        clearTimeout(timeout);
        resolve(address);
      });
      const stopped = () => {
        clearTimeout(timeout);
        this.closed = true;
        reject(new Error("ZONOS3 stopped before it could speak. Try again."));
      };
      this.process.once("error", stopped);
      this.process.once("exit", stopped);
    });
    this.address.catch(() => undefined);
  }

  /** Little-endian 32-bit floats as they are generated. Aborting ends the work in the server. */
  async *speak(text: string, signal: AbortSignal): AsyncGenerator<Float32Array> {
    this.tracked.used();
    const address = await this.address;
    signal.throwIfAborted();
    const response = await fetch(`${address}/v2/generate`, {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` },
      body: JSON.stringify({
        text,
        language: "en_us",
        stream: true,
        speaker_embedding_id: SAVANNAH,
        speaker_mode: "embedding",
      }),
    });
    if (!response.ok || !response.body)
      throw new Error(`ZONOS3 could not speak this text (HTTP ${response.status}).`);
    let rest = Buffer.alloc(0);
    for await (const bytes of response.body) {
      this.tracked.used();
      const data = Buffer.concat([rest, bytes]);
      const samples = new Float32Array(Math.floor(data.length / 4));
      for (let i = 0; i < samples.length; i++) samples[i] = data.readFloatLE(i * 4);
      rest = data.subarray(samples.length * 4);
      if (samples.length) yield samples;
    }
  }

  close() {
    this.closed = true;
    this.tracked.stopping();
    this.process.kill("SIGKILL");
  }
}
