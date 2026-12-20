import type { CakeIntegration, IntegrationMessage } from "../../../../integration-sdk";
import { createHash } from "node:crypto";
import { mkdir, readFile, appendFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// Local echo demo. One writer per session, plain text under the backend user's home.
// Replace the demo storage and echo with your native agent, not another Cake log.
const directory = () => process.env.CAKE_ECHO_DIRECTORY ?? join(homedir(), ".cake-echo-demo");
const file = (ref: string) =>
  join(directory(), createHash("sha256").update(ref).digest("hex") + ".jsonl");
const defaults = { provider: "echo", modelId: "local" };
const echo: CakeIntegration = {
  id: "local-echo",
  name: "Local echo",
  models: {
    async catalog() {
      return {
        providers: [{ id: defaults.provider, name: "Echo" }],
        models: [{ provider: defaults.provider, id: defaults.modelId, name: "Local echo" }],
        defaults,
      };
    },
  },
  async create({ sessionId }) {
    await mkdir(directory(), { recursive: true, mode: 0o700 });
    await writeFile(file(sessionId), "", { flag: "wx", mode: 0o600 });
    return sessionId;
  },
  async open({ nativeRef, emit }) {
    const path = file(nativeRef);
    const messages: IntegrationMessage[] = (await readFile(path, "utf8"))
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => JSON.parse(line));
    const snapshot = () => ({ messages: messages.slice(), streaming: false, model: defaults });
    return {
      async snapshot() {
        return snapshot();
      },
      async submit(input) {
        const { delivery, turnId } = input;
        // Echo only what the user typed. A real provider receives input.text.
        const text = input.displayText ?? input.text;
        if (delivery !== "prompt") throw new Error("Only prompts are supported");
        if (messages.some((message) => message.turnId === turnId)) return;
        const result = "Echo: " + text;
        const pair: IntegrationMessage[] = [
          { id: turnId + ":u", role: "user", text, turnId },
          { id: turnId + ":a", role: "assistant", text: result, turnId },
        ];
        await appendFile(path, JSON.stringify(pair) + "\n");
        messages.push(...pair);
        emit({ type: "snapshot", snapshot: snapshot() });
        emit({ type: "settled", turnId, outcome: "complete", result });
      },
      // Echo has no ongoing generation. A streaming implementation must cancel it.
      async stop() {},
      async close() {},
    };
  },
};
export default echo;
