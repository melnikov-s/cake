// Single-file trusted plugin with several models and options. The installed copy runs outside this
// checkout. It has no `validate`, so Cake alone decides whether a choice is on offer.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  CakeIntegration,
  IntegrationMessage,
  IntegrationSnapshot,
  ModelSelection,
} from "../../src/integration-sdk";

function file(name: string) {
  const directory = process.env.CAKE_SCRIPTED_DIRECTORY;
  if (!directory) throw new Error("Set CAKE_SCRIPTED_DIRECTORY to an isolated fixture directory");
  return join(directory, name);
}
interface NativeSession {
  model?: ModelSelection;
  messages: IntegrationMessage[];
}
const path = (ref: string) => file(createHash("sha256").update(ref).digest("hex") + ".json");
const load = (ref: string): NativeSession => JSON.parse(readFileSync(path(ref), "utf8"));
const trace = (entry: object) => appendFileSync(file("calls.jsonl"), JSON.stringify(entry) + "\n");
const snapshot = (state: NativeSession, active?: string): IntegrationSnapshot => ({
  messages: [...state.messages],
  ...(state.model ? { model: state.model } : {}),
  streaming: !!active,
  activeTurnIds: active ? [active] : [],
});

const harbor: CakeIntegration = {
  id: "harbor",
  name: "Harbor",
  icon: "waves",
  capabilities: { tools: true },
  models: {
    async catalog() {
      return {
        providers: [
          {
            id: "fixture",
            name: "Harbor",
            authenticated: true,
            authLabel: "captain@harbor.example",
            authSource: "HARBOR_ACCOUNT",
          },
        ],
        models: [
          // Deliberately identical to the local Pi fixture's model key.
          { provider: "fixture", id: "fixture-model", name: "Harbor Swift" },
          // Tests withdraw this model by writing the file.
          ...(existsSync(file("withdrawn"))
            ? []
            : [
                {
                  provider: "fixture",
                  id: "harbor-deep",
                  name: "Harbor Deep",
                  options: [
                    {
                      id: "effort",
                      label: "Effort",
                      type: "select" as const,
                      choices: ["low", "high"],
                      default: "low",
                    },
                  ],
                },
              ]),
        ],
        options: [
          {
            id: "region",
            label: "Region",
            type: "select" as const,
            choices: ["north", "south"],
            default: "north",
          },
          {
            id: "gatewayPhrase",
            label: "Gateway phrase",
            type: "string" as const,
            default: "harbor-secret-default",
            secret: true,
          },
        ],
        defaults: { provider: "fixture", modelId: "fixture-model" },
      };
    },
  },
  history: {
    async inspect({ nativeRef }) {
      return snapshot(load(nativeRef));
    },
  },
  async create({ sessionId, model }) {
    const ref = `harbor://${sessionId}`;
    trace({ operation: "create", nativeRef: ref, model });
    writeFileSync(path(ref), JSON.stringify({ model, messages: [] }), { flag: "wx" });
    return ref;
  },
  async open({ nativeRef: ref, emit }) {
    const state = load(ref);
    return {
      async snapshot() {
        return snapshot(state);
      },
      async submit({ turnId, text, displayText }) {
        const asked = displayText ?? text;
        const answer = `Harbor answer: ${asked}`;
        trace({ operation: "submit", nativeRef: ref, turnId });
        state.messages.push({ id: `${turnId}:u`, role: "user", turnId, text: asked });
        emit({ type: "snapshot", snapshot: snapshot(state, turnId) });
        setImmediate(() => {
          state.messages.push({ id: `${turnId}:a`, role: "assistant", turnId, text: answer });
          writeFileSync(path(ref), JSON.stringify(state));
          emit({ type: "snapshot", snapshot: snapshot(state) });
          emit({ type: "settled", turnId, outcome: "complete", result: answer });
        });
      },
      async stop() {},
      async close() {},
    };
  },
};
export default harbor;
