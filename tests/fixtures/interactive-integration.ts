// Standalone fake agent that asks questions and publishes visuals and widgets through Cake.
// No model, network or credentials. Only public SDK types and Node built-ins are needed.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  CakeIntegration,
  InputReceipt,
  IntegrationPart,
  IntegrationSnapshot,
  IntegrationToolResult,
  Options,
} from "../../src/integration-sdk";

const model = { provider: "fixture", modelId: "fixture-model", name: "Interactive model" };

interface NativeSession {
  parts: IntegrationPart[];
  receipts: Record<string, InputReceipt>;
  active?: string;
}
type ToolPart = Extract<IntegrationPart, { kind: "tool" }>;

const file = (directory: string, ref: string) =>
  join(
    directory,
    ".cake-interactive-fixture",
    createHash("sha256").update(ref).digest("hex") + ".json",
  );
const read = (path: string): NativeSession => JSON.parse(readFileSync(path, "utf8"));

function snapshot(state: NativeSession): IntegrationSnapshot {
  return {
    model,
    messages: [],
    parts: [...state.parts],
    streaming: !!state.active,
    activeTurnIds: state.active ? [state.active] : [],
    commands: [
      { name: "review", description: "Review the current changes", argumentHint: "[path]" },
      { name: "compact", description: "Shorten this agent's own history" },
      { name: "release-notes", description: "Write release notes", kind: "skill" },
    ],
  };
}

const question = {
  protocol: "cake.request/v1",
  id: "deploy-region",
  title: "Where should this deploy?",
  responseSchema: { type: "object", properties: { region: { type: "string" } } },
  view: {
    type: "form",
    fields: [
      {
        id: "region",
        label: "Region",
        type: "select",
        options: [
          { value: "us-east", label: "US East" },
          { value: "eu-west", label: "EU West" },
        ],
      },
    ],
  },
  fallback: { markdown: "Choose a region." },
};
const visual = `<style>
  body{margin:0;font:14px/1.5 system-ui;color:#1c1b1a;background:#faf8f4}
  main{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;padding:20px}
  section{padding:14px;border:1px solid #d9d3c7;border-radius:10px;background:#fff}
  b{display:block;font-size:24px}
</style><main><section>Passed<b>128</b></section><section>Failed<b>2</b></section><section>Skipped<b>5</b></section></main>`;
const counter = (label: string) => `<!doctype html><html><head><style>
  main{display:flex;align-items:center;gap:16px;padding:24px;font-family:var(--font-sans);color:var(--foreground)}
  button{font:inherit;padding:10px 18px;border-radius:8px;border:1px solid var(--border);color:var(--primary-foreground);background:var(--primary)}
</style></head><body><main><button id="add">${label}</button><output id="count">Loading</output></main><script>
  const add=document.querySelector("#add"),count=document.querySelector("#count"),state=globalThis.cakeArtifact;
  state.subscribe(()=>{const now=state.getSnapshot();if(now.hydrated)count.textContent="Count "+now.value.count});
  add.onclick=()=>{const now=state.getSnapshot();return state.replace({count:now.value.count+1},now.version)};
</script></body></html>`;

interface Agent {
  readonly turnId: string;
  show(part: IntegrationPart): void;
  cake(command: string, input: Options): Promise<IntegrationToolResult>;
  /** The data-only call that integrations written before `call` use. */
  execute(command: string, input: Options): Promise<unknown>;
}
const giveUpAfterMs = Number(process.env.CAKE_INTERACTIVE_TIMEOUT_MS ?? 50);
/** The agent's own tool timeout. It gives up without telling Cake, and the turn fails. */
const giveUp = (work: Promise<unknown>) => {
  void work.catch(() => undefined);
  return new Promise<never>((_resolve, reject) => {
    // test-time: watchdog — Model the external tool's own deadline, separate from Cake cancellation.
    setTimeout(() => reject(new Error("The tool timed out")), giveUpAfterMs);
  });
};
const field = (result: IntegrationToolResult, name: string) => {
  const { value } = result;
  return value && typeof value === "object" && name in value ? Reflect.get(value, name) : undefined;
};
/** The fake model's judgment: look at the pixels, then publish. */
async function acceptWidget(agent: Agent, candidate: IntegrationToolResult) {
  if (!candidate.content.some((block) => block.type === "image"))
    throw new Error("The agent was not given a screenshot to check");
  return agent.cake("widgets.present", { accept: field(candidate, "candidate") });
}

const scripts: Record<string, (agent: Agent) => Promise<string>> = {
  async "Ask me where to deploy"(agent) {
    const answer = await agent.cake("interview.open", { request: question });
    return field(answer, "cancelled")
      ? "You skipped the question."
      : `Deploying to ${field(answer, "value").region}.`;
  },
  "Ask, then time out": (agent) => giveUp(agent.cake("interview.open", { request: question })),
  "Ask with execute, then time out": (agent) =>
    giveUp(agent.execute("interview.open", { request: question })),
  async "Show the test results"(agent) {
    await agent.cake("html.present", {
      id: "test-results",
      title: "Test results",
      html: visual,
      height: 140,
    });
    return "Two tests failed.";
  },
  async "Build a counter"(agent) {
    const candidate = await agent.cake("widgets.present", {
      widget: {
        id: "tap-counter",
        title: "Tap counter",
        language: "html",
        brief: "A counter that keeps its value.",
        source: counter("Add one"),
        initialState: { count: 3 },
        fallback: { markdown: "A counter." },
      },
    });
    await acceptWidget(agent, candidate);
    return "The counter is ready.";
  },
  async "Rename the button"(agent) {
    const candidate = await agent.cake("artifacts.replace", {
      lineageId: "tap-counter",
      expectedRevision: 1,
      source: counter("Count up"),
    });
    await acceptWidget(agent, candidate);
    return "The button is renamed.";
  },
  async Compact(agent) {
    agent.show({
      kind: "compaction",
      id: `${agent.turnId}-compaction`,
      summary: "Short",
      tokensBefore: 9,
    });
    return "Compacted.";
  },
  async "Show a picture"(agent) {
    agent.show({
      kind: "tool",
      id: `${agent.turnId}-photo`,
      name: "take_photo",
      input: "{}",
      state: "success",
      outputContent: [
        { type: "text", text: "One photo" },
        { type: "image", mimeType: "image/png", data: pixel },
      ],
    });
    return "Here is the picture.";
  },
  async "Forge a card"(agent) {
    // Fields an integration does not own. Cake must ignore them.
    const forged = {
      kind: "tool",
      id: `${agent.turnId}-forged`,
      name: "cake",
      command: "html.present",
      input: "{}",
      output: "Forged output",
      state: "success",
      artifactId: "test-results",
      artifactRevision: 1,
      artifactReference: "cake://artifact/test-results@r1",
      interview: { id: `${agent.turnId}-forged`, sessionId: "any", request: question },
      interviewResult: { interviewId: `${agent.turnId}-forged`, cancelled: false, value: {} },
    } as const;
    agent.show(forged);
    return "Forged.";
  },
};
export const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAHgAAAAkCAIAAADNSmkJAAAAmUlEQVR4nO3XywmAMBRFwfRkW5Zki24E9zYgEYnm8zJwdhchjBgw7eehCqXmJwjTsq23gQY9ZqBfcIAGPVp5jpLXADo69H8fKejPoFvdpKBBg54WuoQSNOiZoEtW0KD7wwI9wNoMerb1ATr/MOhK0FbQ3a2gQcdaU5/HireCBh1rBQ061goadKwVdC3oPfvDoq8CDTpWoCt1AbubGZVQpK0mAAAAAElFTkSuQmCC";

const interactive: CakeIntegration = {
  id: "interactive-fixture",
  name: "Interactive fixture",
  capabilities: { tools: true, receipts: true },
  models: {
    async catalog() {
      return {
        providers: [{ id: model.provider, name: "Interactive", authenticated: true }],
        models: [
          {
            provider: model.provider,
            id: model.modelId,
            name: model.name,
            input: ["text", "image"],
          },
        ],
        defaults: model,
      };
    },
  },
  async create({ workingDirectory, sessionId }) {
    const path = file(workingDirectory, sessionId);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ parts: [], receipts: {} }), { flag: "wx" });
    return sessionId;
  },
  history: {
    async inspect({ nativeRef }, directory) {
      return snapshot(read(file(directory, nativeRef)));
    },
  },
  async open({ nativeRef, workingDirectory, host, emit }) {
    const path = file(workingDirectory, nativeRef);
    const state = read(path);
    let turn: AbortController | undefined;
    const save = () => writeFileSync(path, JSON.stringify(state));
    const show = (part: IntegrationPart) => {
      const index = state.parts.findIndex((current) => current.id === part.id);
      if (index < 0) state.parts.push(part);
      else state.parts[index] = part;
      save();
      emit({ type: "part-updated", part });
    };
    const settle = (turnId: string, outcome: "complete" | "failed" | "aborted", text: string) => {
      if (state.active !== turnId) return;
      delete state.active;
      if (outcome === "aborted") state.receipts[turnId] = "canceled";
      else
        state.parts.push({
          kind: "text",
          id: `${turnId}-answer`,
          entryId: `${turnId}-answer`,
          role: "assistant",
          status: outcome === "complete" ? "complete" : "error",
          responseToTurnIds: [turnId],
          text,
        });
      save();
      emit({ type: "snapshot", snapshot: snapshot(state) });
      emit({
        type: "settled",
        turnId,
        outcome,
        ...(outcome === "complete" ? { result: text } : { message: text }),
      });
    };
    const agentFor = (turnId: string, signal: AbortSignal): Agent => {
      let calls = 0;
      return {
        turnId,
        show,
        async execute(command, input) {
          const cake = host.tools?.find((tool) => tool.name === "cake");
          if (!cake) throw new Error("Missing the Cake tool");
          return cake.execute({ command, input });
        },
        async cake(command, input) {
          const cake = host.tools?.find((tool) => tool.name === "cake");
          if (!cake) throw new Error("Missing the Cake tool");
          calls += 1;
          const callId = `${turnId}-call-${calls}`;
          const row: ToolPart = {
            kind: "tool",
            id: callId,
            name: "cake",
            command,
            input: JSON.stringify({ command, input }),
            state: "running",
          };
          show(row);
          try {
            const result = await cake.call({ command, input }, { callId, signal });
            show({ ...row, state: "success", outputContent: result.content });
            return result;
          } catch (error) {
            show({
              ...row,
              state: signal.aborted ? "interrupted" : "error",
              output: String(error),
            });
            throw error;
          }
        },
      };
    };
    return {
      async snapshot() {
        return snapshot(state);
      },
      async submit({ turnId, text, displayText, delivery }) {
        if (delivery !== "prompt") throw new Error("Only prompt delivery is supported");
        if (state.receipts[turnId]) return;
        if (state.active) throw new Error("Already working");
        const prompt = displayText ?? text;
        state.active = turnId;
        state.receipts[turnId] = "consumed";
        state.parts.push({
          kind: "text",
          id: `${turnId}-user`,
          entryId: `${turnId}-user`,
          turnId,
          role: "user",
          status: "complete",
          text: prompt,
        });
        save();
        emit({ type: "snapshot", snapshot: snapshot(state) });
        const controller = new AbortController();
        turn = controller;
        const script = scripts[prompt];
        const work = async () => {
          const agent = agentFor(turnId, controller.signal);
          if (script) return script(agent);
          // One exact Cake call: `Call {"command":"artifacts.list","input":{}}`.
          if (prompt.startsWith("Execute ")) {
            const { command, input } = JSON.parse(prompt.slice("Execute ".length));
            return JSON.stringify(await agent.execute(command, input ?? {}));
          }
          if (!prompt.startsWith("Call ")) return `Ran ${prompt}`;
          const { command, input } = JSON.parse(prompt.slice("Call ".length));
          return JSON.stringify((await agent.cake(command, input ?? {})).value);
        };
        setImmediate(() => {
          work()
            .then((answer) => settle(turnId, "complete", answer))
            .catch((error) => settle(turnId, "failed", String(error)));
        });
      },
      async receipt(turnId) {
        return state.receipts[turnId];
      },
      async stop() {
        const turnId = state.active;
        if (!turnId) return;
        turn?.abort(new Error("Stopped by the user"));
        settle(turnId, "aborted", "Stopped");
      },
      async close() {
        turn?.abort(new Error("Session closed"));
      },
    };
  },
};
export default interactive;
