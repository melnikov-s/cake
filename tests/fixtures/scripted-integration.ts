// Single-file trusted plugin. The installed copy runs outside this checkout.
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  CakeIntegration,
  InputReceipt,
  IntegrationMessage,
  IntegrationSnapshot,
  ModelSelection,
} from "../../src/integration-sdk";

// Deliberately identical to the local Pi fixture's model key.
const defaults = { provider: "fixture", modelId: "fixture-model" };
function file(name: string) {
  const directory = process.env.CAKE_SCRIPTED_DIRECTORY;
  if (!directory) throw new Error("Set CAKE_SCRIPTED_DIRECTORY to an isolated fixture directory");
  return join(directory, name);
}
function trace(operation: string, nativeRef?: string, turnId?: string, status?: InputReceipt) {
  appendFileSync(
    file("calls.jsonl"),
    JSON.stringify({ operation, nativeRef, turnId, status }) + "\n",
  );
}

interface NativeSession {
  model: ModelSelection;
  messages: IntegrationMessage[];
  receipts: Record<string, InputReceipt>;
  active?: string;
}
function path(ref: string) {
  return file(createHash("sha256").update(ref).digest("hex") + ".json");
}
function load(ref: string): NativeSession {
  return JSON.parse(readFileSync(path(ref), "utf8"));
}
function snapshot(state: NativeSession): IntegrationSnapshot {
  return {
    messages: [...state.messages],
    model: state.model,
    streaming: !!state.active,
    activeTurnIds: state.active ? [state.active] : [],
  };
}
function receipt(ref: string, turnId: string) {
  const status = load(ref).receipts[turnId];
  trace("receipt", ref, turnId, status);
  return status;
}

const scripted: CakeIntegration = {
  id: "scripted",
  name: "Scripted",
  capabilities: { tools: true, receipts: true },
  models: {
    async catalog() {
      trace("catalog");
      return {
        providers: [{ id: defaults.provider, name: "Scripted", authenticated: true }],
        models: [{ provider: defaults.provider, id: defaults.modelId, name: "Scripted model" }],
        defaults,
      };
    },
    async validate({ provider, modelId }) {
      trace("validate");
      if ((provider && provider !== defaults.provider) || (modelId && modelId !== defaults.modelId))
        throw new Error("Unknown scripted model");
    },
  },
  history: {
    async inspect({ nativeRef }) {
      trace("inspect", nativeRef);
      return snapshot(load(nativeRef));
    },
    async receipt({ nativeRef }, _cwd, id) {
      return receipt(nativeRef, id);
    },
  },
  async create({ sessionId, model }) {
    const ref = `remote://fixture/${sessionId}:1`;
    trace("create", ref);
    writeFileSync(
      path(ref),
      JSON.stringify({ model: model ?? defaults, messages: [], receipts: {} }),
      { flag: "wx" },
    );
    return ref;
  },
  async open({ nativeRef: ref, host, emit }) {
    trace("open", ref);
    const state = load(ref);
    let closed = false;
    function publish() {
      writeFileSync(path(ref), JSON.stringify(state));
      emit({ type: "snapshot", snapshot: snapshot(state) });
    }
    function settle(turnId: string, outcome: "complete" | "aborted" | "failed", text?: string) {
      if (closed || state.active !== turnId) return;
      delete state.active;
      if (outcome === "aborted") state.receipts[turnId] = "canceled";
      if (text) state.messages.push({ id: `${turnId}:a`, role: "assistant", turnId, text });
      publish();
      emit({
        type: "settled",
        turnId,
        outcome,
        ...(outcome === "complete" ? { result: text } : { message: text }),
      });
    }
    async function respond(text: string, turnId: string) {
      if (closed || state.active !== turnId) return;
      const { instructions, skills } = await host.resources();
      if (closed || state.active !== turnId) return;
      if (text === "Remember the lilac door") {
        settle(turnId, "complete", `Scripted answer: ${text} ${"x".repeat(60_000)} last detail`);
        return;
      }
      if (text === "Check inherited dialogue") {
        const inherited =
          instructions.includes("Remember the lilac door") &&
          instructions.includes("last detail") &&
          instructions.indexOf("What color?") > instructions.indexOf("last detail") &&
          instructions.includes("Pi reply") &&
          instructions.split("Scripted answer: Remember the lilac door").length === 2;
        settle(turnId, "complete", inherited ? "Dialogue intact" : "Dialogue missing");
        return;
      }
      if (text === "Describe host resources") {
        settle(
          turnId,
          "complete",
          `${instructions.length} instruction characters, ${skills?.length ?? 0} skills`,
        );
        return;
      }
      if (text === "Hold this turn") {
        state.messages.push({
          id: `${turnId}:a`,
          role: "assistant",
          turnId,
          text: "Partial scripted response",
        });
        publish();
        return; // Deliberately stall until Stop, including across a reconnect.
      }
      if (text === "Delegate to Pi") {
        const cake = host.tools?.find((tool) => tool.name === "cake");
        if (!cake) throw new Error("Missing scoped Cake tool");
        await cake.execute({
          command: "sessions.create-child",
          input: {
            title: "Pi worker",
            model: "Local Pi",
            resultDelivery: "reply",
            assignment: { description: "Pi worker", body: "PI_WORKER" },
          },
        });
        settle(turnId, "complete", "Requested Pi worker");
      } else if (text.includes("PI_RESULT")) {
        settle(turnId, "complete", "Scripted received Pi result");
      } else if (text.includes("SCRIPTED_WORKER")) {
        settle(turnId, "complete", "SCRIPTED_RESULT: completed the assigned scripted check.");
      } else {
        settle(turnId, "complete", `Scripted answer: ${text}`);
      }
    }
    return {
      async snapshot() {
        return snapshot(state);
      },
      async submit(input) {
        const { turnId, delivery } = input;
        // Match scripted commands and echo only the original user input.
        const text = input.displayText ?? input.text;
        trace("submit", ref, turnId);
        if (delivery !== "prompt") throw new Error("Only prompt delivery is supported");
        if (text === "Refuse this first send") throw new Error("Scripted rejection");
        if (Object.hasOwn(state.receipts, turnId)) return;
        if (state.active) throw new Error("Already streaming");
        state.active = turnId;
        state.receipts[turnId] = "consumed";
        state.messages.push({ id: `${turnId}:u`, role: "user", turnId, text });
        publish();
        setImmediate(
          () =>
            void respond(text, turnId).catch((error) => settle(turnId, "failed", String(error))),
        );
      },
      async receipt(turnId) {
        return receipt(ref, turnId);
      },
      async stop() {
        trace("stop", ref, state.active);
        if (state.active) settle(state.active, "aborted");
      },
      async close() {
        closed = true;
        trace("close", ref);
      },
    };
  },
};
export default scripted;
