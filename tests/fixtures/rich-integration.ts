// Standalone example. Only the public SDK types and Node built-ins are needed.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  CakeIntegration,
  IntegrationPart,
  IntegrationSnapshot,
  IntegrationUsage,
} from "../../src/integration-sdk";

// This local demo has synthetic usage and no remote job to resume. Closing
// cancels any running simulation. Store native records, not copies of Cake views.
interface Report {
  id: string;
  question: string;
  state: "running" | "complete" | "aborted" | "failed";
}
const model = { provider: "fixture", modelId: "fixture-model", name: "Activity model" };
function usage(count: number): IntegrationUsage {
  return {
    tokens: {
      input: 120 * count,
      output: 36 * count,
      cacheRead: 0,
      cacheWrite: 0,
      total: 156 * count,
    },
    cost: 0.002 * count,
    context: { tokens: 156, contextWindow: 8192, percent: 1.9 },
  };
}
const image =
  "iVBORw0KGgoAAAANSUhEUgAAAHgAAAAkCAIAAADNSmkJAAAAmUlEQVR4nO3XywmAMBRFwfRkW5Zki24E9zYgEYnm8zJwdhchjBgw7eehCqXmJwjTsq23gQY9ZqBfcIAGPVp5jpLXADo69H8fKejPoFvdpKBBg54WuoQSNOiZoEtW0KD7wwI9wNoMerb1ATr/MOhK0FbQ3a2gQcdaU5/HireCBh1rBQ061goadKwVdC3oPfvDoq8CDTpWoCt1AbubGZVQpK0mAAAAAElFTkSuQmCC";
function file(directory: string, ref: string) {
  return join(
    directory,
    ".cake-rich-fixture",
    createHash("sha256").update(ref).digest("hex") + ".json",
  );
}
function read(path: string): Report[] {
  return JSON.parse(readFileSync(path, "utf8"));
}

// Reuse stable native IDs when replacing a running part and on every cold read.
function parts({ id, question, state }: Report): IntegrationPart[] {
  const running = state === "running";
  const status = running
    ? "running"
    : state === "complete"
      ? "success"
      : state === "aborted"
        ? "interrupted"
        : "error";
  const output = running
    ? "Reading sample data…"
    : state === "complete"
      ? "12 checks passed"
      : "Report interrupted";
  const result: IntegrationPart[] = [
    {
      id: `user-${id}`,
      entryId: `user-${id}`,
      kind: "text",
      role: "user",
      status: "complete",
      text: question,
    },
    {
      id: `reasoning-${id}`,
      kind: "reasoning",
      status: "complete",
      text: "Compare the sample counts before publishing the report.",
    },
    {
      id: `tool-report-${id}`,
      kind: "tool",
      name: "check_report",
      state: status,
      input: JSON.stringify({ path: "report.txt" }),
      output,
      nestedCalls: {
        ...(running ? null : { complete: true }),
        calls: [
          {
            id: `verify-${id}`,
            name: "verify_counts",
            state: status,
            input: JSON.stringify({ expected: 12 }),
            output,
            outputAvailability: "live",
          },
        ],
      },
    },
  ];
  if (state === "complete")
    result.push(
      {
        id: `tool-edit-${id}`,
        kind: "tool",
        name: "edit",
        filePath: "report.txt",
        input: JSON.stringify({ path: "report.txt" }),
        state: "success",
        diff: "@@ -1 +1 @@\n-Checks pending\n+All 12 checks passed",
        output: "Report updated",
      },
      {
        id: `chart-${id}`,
        kind: "attachment",
        name: "sample.png",
        attachmentKind: "image",
        mediaType: "image/png",
        data: image,
      },
      {
        id: `answer-${id}`,
        entryId: `answer-${id}`,
        kind: "text",
        role: "assistant",
        status: "complete",
        responseToTurnIds: [id],
        text: "Report ready.",
      },
    );
  if (state === "failed")
    result.push({
      id: `error-${id}`,
      kind: "notice",
      tone: "error",
      title: "Report failed",
      detail: "Missing sample data",
    });
  return result;
}
function snapshot(reports: Report[]): IntegrationSnapshot {
  const latest = reports.at(-1);
  const streaming = latest?.state === "running";
  return {
    model,
    messages: [],
    parts: reports.flatMap(parts),
    streaming,
    activeTurnIds: streaming ? [latest.id] : [],
    usage: latest ? usage(reports.length) : undefined,
    extensionUi: { statuses: latest ? [{ key: "report", text: latest.state }] : [] },
  };
}

const integration: CakeIntegration = {
  id: "rich-fixture",
  name: "Rich fixture",
  models: {
    async catalog() {
      return {
        providers: [{ id: model.provider, name: "Report provider", authenticated: true }],
        models: [
          { provider: model.provider, id: model.modelId, name: model.name, contextWindow: 8192 },
        ],
        defaults: model,
      };
    },
  },
  async create({ workingDirectory, sessionId }) {
    const path = file(workingDirectory, sessionId);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "[]", { flag: "wx" });
    return sessionId;
  },
  history: {
    async inspect({ nativeRef }, directory) {
      return snapshot(read(file(directory, nativeRef)));
    },
  },
  async open({ nativeRef, workingDirectory, emit }) {
    const path = file(workingDirectory, nativeRef);
    const reports = read(path);
    let cancel: (() => void) | undefined;
    const save = () => writeFileSync(path, JSON.stringify(reports));
    function finish(state: Exclude<Report["state"], "running">) {
      const report = reports.at(-1);
      if (report?.state !== "running") return;
      cancel?.();
      cancel = undefined;
      report.state = state;
      save();
      emit({ type: "snapshot", snapshot: snapshot(reports) });
      emit({
        type: "settled",
        turnId: report.id,
        outcome: state,
        result: state === "complete" ? "Report ready." : undefined,
        message: state === "failed" ? "Missing sample data" : undefined,
      });
    }
    return {
      async snapshot() {
        return snapshot(reports);
      },
      async submit({ turnId, text, displayText, delivery }) {
        if (delivery !== "prompt") throw new Error("Only prompt delivery is supported");
        if (reports.some((report) => report.id === turnId)) return;
        if (reports.at(-1)?.state === "running") throw new Error("Already working");
        // A real model receives text, including host context. Show only the human question.
        const question = displayText ?? text;
        const report: Report = { id: turnId, question, state: "running" };
        reports.push(report);
        save();
        emit({ type: "streaming", streaming: true });
        for (const part of parts(report)) emit({ type: "part-updated", part });
        emit({ type: "usage-updated", usage: usage(reports.length), diagnostics: [] });
        emit({
          type: "extension-ui",
          event: { kind: "status", key: "report", text: "running" },
        });
        const done = () => {
          if (reports.at(-1) === report) finish(question === "Show error" ? "failed" : "complete");
        };
        // Optional local test handshake: creating a marker releases the live step.
        const gate = process.env.CAKE_RICH_GATE;
        if (gate) {
          const watcher = watch(dirname(gate), () => {
            if (existsSync(gate)) done();
          });
          cancel = () => watcher.close();
          if (existsSync(gate)) done();
        } else {
          const timer = setImmediate(done);
          cancel = () => clearImmediate(timer);
        }
      },
      async stop() {
        finish("aborted");
      },
      async close() {
        finish("aborted");
      },
    };
  },
};
export default integration;
