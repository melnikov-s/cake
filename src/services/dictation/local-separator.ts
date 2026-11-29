import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { Schema } from "effect";
import { DictationAudio } from "../../contracts/dictation/dictation-data";

const Reply = Schema.Union([
  Schema.Struct({ ready: Schema.Literal(true) }),
  Schema.Struct({ reset: Schema.Literal(true) }),
  Schema.Struct({ pcm: DictationAudio.fields.pcm, enrolled: Schema.Boolean }),
]);
const decode = Schema.decodeUnknownSync(Reply);

/** One optional sidecar per native worker. The dictation lock serializes its requests. */
export class LocalSeparator {
  private readonly child: ChildProcessWithoutNullStreams;
  private pending?: (reply?: typeof Reply.Type) => void;
  private closed = false;
  readonly ready: Promise<void>;

  constructor(directory: string) {
    if (!isAbsolute(directory)) throw new Error("Expected an absolute dictation trial directory");
    this.child = spawn(
      join(directory, "venv", "bin", "python"),
      ["-BEs", join(directory, "live_separator.py")],
      {
        stdio: "pipe",
        env: {
          ...process.env,
          HF_HUB_OFFLINE: "1",
          VECLIB_MAXIMUM_THREADS: "1",
          OPENBLAS_NUM_THREADS: "1",
        },
      },
    );
    // Neither diagnostics from third-party libraries nor wire data enter Cake's logs.
    this.child.stderr.resume();
    const lines = createInterface({ input: this.child.stdout });
    lines.on("line", (line) => {
      try {
        this.pending?.(decode(JSON.parse(line)));
      } catch {
        this.close();
      }
    });
    lines.once("close", () => this.close());
    this.child.once("error", () => this.close());
    this.child.once("exit", () => this.close());
    this.child.stdin.on("error", () => this.close());
    // Cold Torch/librosa initialization can take over 12 s on a busy machine.
    // Leave time for the stock reply inside the renderer's 30 s preparation budget.
    this.ready = this.response(27_000).then((reply) => {
      if (!("ready" in reply)) throw new Error("Invalid dictation separator startup");
    });
  }

  private response(timeoutMs: number): Promise<typeof Reply.Type> {
    return new Promise((resolve, reject) => {
      if (this.closed || this.pending) {
        reject(new Error("Dictation separator unavailable"));
        return;
      }
      const timer = setTimeout(() => this.close(), timeoutMs);
      this.pending = (reply) => {
        clearTimeout(timer);
        this.pending = undefined;
        if (reply) resolve(reply);
        else reject(new Error("Dictation separator stopped responding"));
      };
    });
  }

  async process(pcm: string, final: boolean, fresh: boolean) {
    // Leave room for a scheduling spike, but fail before the capture backlog limit.
    const response = this.response(Math.min(6_000, 3_500 + ((pcm.length * 3) / 256) * 0.7));
    if (!this.closed)
      this.child.stdin.write(`${JSON.stringify({ operation: "process", pcm, final, fresh })}\n`);
    const reply = await response;
    if (!("pcm" in reply)) throw new Error("Invalid dictation separator response");
    const samples = Buffer.from(reply.pcm, "base64");
    if (samples.length > 640_000 || samples.length % 4 || samples.toString("base64") !== reply.pcm)
      throw new Error("Invalid dictation separator PCM");
    for (let i = 0; i < samples.length; i += 4) {
      const sample = samples.readFloatLE(i);
      if (!Number.isFinite(sample) || Math.abs(sample) > 1)
        throw new Error("Invalid dictation separator PCM");
    }
    return reply;
  }

  async reset() {
    const response = this.response(1_000);
    if (!this.closed) this.child.stdin.write('{"operation":"reset"}\n');
    if (!("reset" in (await response))) throw new Error("Invalid dictation separator reset");
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.pending?.();
    this.child.kill("SIGKILL");
  }
}
