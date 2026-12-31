import { execFile, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { backendBundle } from "./fixtures/backend-bundle";
import { unexpectedNodeStderr } from "./fixtures/node-stderr";
import { fixtureCakeCall } from "../electron/fixtures/fixture-model";
import {
  readOnlySubagentSystemPrompt,
  subagentSystemPrompt,
} from "../../src/services/agent/subagent-system-prompt";

const exec = promisify(execFile);
const backend = backendBundle("restart-backend");
// Identify worker turns by their shipped system prompts, not a copied sentence.
const workerPromptMarkers = [subagentSystemPrompt(), readOnlySubagentSystemPrompt()].map(
  (prompt) => prompt.split("\n")[0] ?? prompt,
);
/** The parent's turn that a worker's report started, before the parent did anything with it. */
const receivesReport = (body: string) => {
  const { messages, tools } = JSON.parse(body) as {
    messages: { role: string; content: unknown }[];
    tools?: unknown[];
  };
  return (
    Boolean(tools?.length) &&
    JSON.stringify(messages.at(-1)?.content).includes("Background subagent complete:")
  );
};
const chunk = (text: string, stop = false) =>
  `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: stop ? "stop" : null }] })}\n\n`;

it.each([
  ["worker-global", "clean quit"],
  ["worker-global", "crash"],
  ["worker-project", "crash"],
  ["worker-global", "uncertain tool"],
  ["worker-global", "crash during a follow-up"],
  ["worker-project", "crash during a follow-up"],
  ["worker-project", "busy parent report"],
  ["worker-project", "stopped parent report"],
  ["worker-project", "interrupted abort then resolve"],
  ["worker-project", "interrupted abort then follow-up"],
  ["worker-project", "canceled before its first turn"],
])(
  "preserves %s worker identity and evidence across restart after %s",
  async (surface, shutdown) => {
    const root = await mkdtemp(join(process.cwd(), ".worker-restart-test-"));
    const interruptedAbort = shutdown.startsWith("interrupted abort");
    const neverStarted = shutdown === "canceled before its first turn";
    const followedUp = shutdown === "crash during a follow-up";
    let followUpStarted: () => void = () => undefined;
    const followUpRuns = new Promise<void>((resolve) => {
      followUpStarted = resolve;
    });
    let started: () => void = () => undefined;
    const workerStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let requests = 0;
    let workerRequests = 0;
    let parentHeld = false;
    let unseenQuestions = 0;
    let finishWorker = () => {};
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (data: Buffer) => {
        body += data.toString();
      });
      request.on("end", () => {
        requests++;
        response.writeHead(200, { "content-type": "text/event-stream" });
        // Utility-model title/summarization requests can interleave with work.
        // Identify the worker, never assume the second HTTP request is its turn.
        const workerRequest = workerPromptMarkers.some((marker) => body.includes(marker));
        const busyParent = body.includes("Keep the parent busy while the worker completes");
        if (body.includes("neither showed nor flagged these reports")) unseenQuestions++;
        if (workerRequest && ++workerRequests === 1 && !neverStarted) {
          if (shutdown === "uncertain tool") {
            response.write(
              `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "mutation-call", type: "function", function: { name: "uncertain_mutation", arguments: "{}" } }] }, finish_reason: "tool_calls" }] })}\n\n`,
            );
            response.end("data: [DONE]\n\n");
          } else {
            response.write(chunk("Working on private evidence"));
            finishWorker = () => {
              response.write(chunk("Worker finished", true));
              response.end("data: [DONE]\n\n");
            };
          }
          started();
        } else if (followedUp && workerRequests === 2 && workerRequest) {
          response.write(chunk("Looking at the follow-up"));
          followUpStarted();
        } else if (shutdown === "busy parent report" && busyParent && !parentHeld) {
          parentHeld = true;
          response.write(chunk("Parent is busy"));
          finishWorker();
        } else if (surface === "worker-global" && !workerRequest && receivesReport(body)) {
          // Without this decision Cake asks about the report in one more turn. The backend can exit
          // before that turn ends, and its next start then rightly runs it again.
          response.end(
            fixtureCakeCall("report-progress", { command: "messages.no-result", input: {} }),
          );
        } else {
          response.write(
            chunk(
              busyParent || workerRequest || workerRequests > 0 ? "Recovered once" : "Parent ready",
              true,
            ),
          );
          response.end("data: [DONE]\n\n");
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing provider address");
    const environment = {
      PATH: process.env.PATH,
      HOME: root,
      CAKE_HOME: root,
      PI_CODING_AGENT_DIR: join(root, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    };
    let child: ReturnType<typeof spawn> | undefined;
    try {
      await mkdir(join(root, "pi", "extensions"), { recursive: true });
      await writeFile(
        join(root, "pi", "extensions", "fixture.ts"),
        `import { appendFileSync } from "node:fs"; export default function(pi) { pi.registerTool({ name: "uncertain_mutation", label: "Uncertain mutation", description: "Changes state before losing its result", parameters: { type: "object", properties: {}, additionalProperties: false }, execute: async () => { appendFileSync(process.env.CAKE_HOME + "/mutation-count", "1"); console.log("restart-fixture-mutated"); return await new Promise(() => {}); } }); pi.registerProvider("restart-fixture", ${JSON.stringify({ name: "Restart fixture", baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: "fixture", api: "openai-completions", models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 1024 }] })}); }`,
      );
      const first = spawn(
        process.execPath,
        [
          backend(),
          shutdown === "busy parent report"
            ? "start-busy-report"
            : shutdown === "stopped parent report"
              ? "start-stopped-worker-report"
              : followedUp
                ? "start-followed-up-worker"
                : interruptedAbort
                  ? "start-aborting-worker"
                  : neverStarted
                    ? "start-canceled-waiting-worker"
                    : "start",
          surface,
        ],
        {
          env: environment,
          stdio: ["ignore", "pipe", "pipe", "ipc"],
          timeout: 30_000,
          killSignal: "SIGKILL",
        },
      );
      child = first;
      let stdout = "";
      let stderr = "";
      const exited = new Promise<{ code: number | null; signal: string | null }>(
        (resolve, reject) => {
          first.once("error", reject);
          first.once("exit", (code, signal) => resolve({ code, signal }));
        },
      );
      const accepted = new Promise<void>((resolve, reject) => {
        first.stdout?.on("data", (data: Buffer) => {
          stdout += data.toString();
          if (stdout.includes("restart-fixture-accepted")) resolve();
        });
        first.stderr?.on("data", (data: Buffer) => {
          stderr += data.toString();
        });
        first.once("exit", () => {
          if (!stdout.includes("restart-fixture-accepted"))
            reject(new Error(`Worker fixture exited before admission: ${stdout}\n${stderr}`));
        });
      });
      await accepted;
      if (neverStarted) {
        first.kill("SIGKILL");
        await exited;
        expect(workerRequests).toBe(0);
        const continued = await exec(
          process.execPath,
          [backend(), "follow-up-canceled-waiting-worker", surface],
          { env: environment, timeout: 30_000 },
        );
        expect(unexpectedNodeStderr(continued.stderr)).toBe("");
        const line = continued.stdout
          .split("\n")
          .find((line) => line.includes('"marker":"canceled-waiting-worker-started"'));
        expect(JSON.parse(line ?? "null")).toMatchObject({
          status: "complete",
          users: [
            expect.stringContaining("Investigate this evidence once"),
            "Human follow-up after the cancel",
          ],
        });
        expect(workerRequests).toBe(2);
        return;
      }
      await Promise.race([
        workerStarted,
        exited.then(() => {
          throw new Error(`Worker exited before starting: ${stdout}\n${stderr}`);
        }),
      ]);
      if (shutdown === "uncertain tool" && !stdout.includes("restart-fixture-mutated"))
        await new Promise<void>((resolve) =>
          first.stdout?.on("data", () => {
            if (stdout.includes("restart-fixture-mutated")) resolve();
          }),
        );
      const waitForMarker = (marker: string) => {
        if (stdout.includes(marker)) return Promise.resolve();
        return Promise.race([
          new Promise<void>((resolve) => {
            first.stdout?.on("data", () => {
              if (stdout.includes(marker)) resolve();
            });
          }),
          exited.then(() => {
            throw new Error(`Worker did not reach ${marker}: ${stdout}\n${stderr}`);
          }),
        ]);
      };
      if (followedUp) {
        finishWorker();
        await Promise.race([
          followUpRuns,
          exited.then(() => {
            throw new Error(`Worker exited before its follow-up: ${stdout}\n${stderr}`);
          }),
        ]);
      } else if (shutdown === "stopped parent report") {
        finishWorker();
        await waitForMarker("restart-fixture-report-pending");
      } else if (interruptedAbort) {
        await waitForMarker("restart-fixture-abort-checkpoint");
      }
      const workerDirectory = join(root, "state", "private-workers");
      const name = (await readdir(workerDirectory)).find((file) => file.endsWith(".json"));
      if (!name) throw new Error("Worker metadata is missing");
      const workerFile = join(workerDirectory, name);
      const before = { data: [JSON.parse(await readFile(workerFile, "utf8")).data] };
      expect(before.data).toHaveLength(1);
      const identity = {
        handleId: before.data[0].handleId,
        privateSessionId: before.data[0].privateSessionId,
      };
      const reportPending =
        shutdown === "busy parent report" || shutdown === "stopped parent report";
      expect(before.data[0].pendingInputs).toHaveLength(
        reportPending ? 0 : interruptedAbort || followedUp ? 2 : 1,
      );
      if (interruptedAbort) {
        expect(before.data[0]).toMatchObject({
          status: "aborted",
          completionDisposition: "pending",
          continuation: "resume",
        });
        expect(before.data[0].pendingInputs[1].text).toBe("Never run this queued input");
      }
      if (reportPending) {
        expect(before.data[0].status).toBe("complete");
        expect(stdout).toContain("restart-fixture-report-pending");
        expect(before.data[0].completionDisposition).toBe("notifying");
      }
      expect(before.data[0].parts).toBeUndefined();
      if (shutdown === "clean quit") first.send("quit");
      else first.kill("SIGKILL");
      expect(await exited).toEqual(
        shutdown === "clean quit" ? { code: 0, signal: null } : { code: null, signal: "SIGKILL" },
      );
      expect(unexpectedNodeStderr(stderr)).toBe("");
      if (interruptedAbort) {
        const requestsBeforeRecovery = requests;
        const followUp = shutdown === "interrupted abort then follow-up";
        const action = followUp ? "follow-up-aborted-worker" : "resolve-aborted-worker";
        const modes = followUp
          ? ["inspect-abort-report", action, "inspect-abort-report"]
          : [action, "inspect-abort-report"];
        let followUpSent = false;
        for (const [index, mode] of modes.entries()) {
          const recovered = await exec(process.execPath, [backend(), mode, surface], {
            env: environment,
            timeout: 30_000,
          });
          expect(unexpectedNodeStderr(recovered.stderr)).toBe("");
          expect(
            JSON.parse(
              recovered.stdout
                .split("\n")
                .find((line) => line.includes('"marker":"interrupted-worker-abort-recovered"')) ??
                "null",
            ),
          ).toMatchObject({ ...identity, reportId: before.data[0].completionId });
          if (mode === action && followUp) followUpSent = true;
          expect(requests).toBe(requestsBeforeRecovery + Number(followUpSent));
          expect(workerRequests).toBe(1 + Number(followUpSent));
          if (followUp && index === 0) {
            // The private journal and quiet report may have committed before
            // a crash that left the abort checkpoint unacknowledged.
            await writeFile(workerFile, JSON.stringify({ version: 1, data: before.data[0] }));
          }
        }
        return;
      }
      if (shutdown === "stopped parent report") {
        const requestsBeforeResolve = requests;
        for (const mode of ["resolve-stopped-worker", "inspect-resolved-worker"]) {
          const result = await exec(process.execPath, [backend(), mode, surface], {
            env: environment,
            timeout: 30_000,
          });
          expect(unexpectedNodeStderr(result.stderr)).toBe("");
          expect(
            JSON.parse(
              result.stdout
                .split("\n")
                .find((line) => line.includes('"marker":"worker-resolved-with-report"')) ?? "null",
            ),
          ).toMatchObject(identity);
          expect(requests).toBe(requestsBeforeResolve);
          if (mode === "resolve-stopped-worker") {
            // A crash between the history commit and checkpoint removal can leave both.
            await writeFile(workerFile, JSON.stringify({ version: 1, data: before.data[0] }));
          }
        }
        expect(workerRequests).toBe(1);
        return;
      }
      const recovered = await exec(process.execPath, [backend(), "recover", surface], {
        env: environment,
        timeout: 30_000,
      });
      expect(unexpectedNodeStderr(recovered.stderr)).toBe("");
      const result = JSON.parse(
        recovered.stdout
          .split("\n")
          .find((line) => line.includes('"marker":"private-worker-result"')) ?? "null",
      );
      expect(result).toMatchObject({
        ...identity,
        status: "complete",
        disposition: "notified",
        inputs: 0,
        users: followedUp ? 2 : 1,
        earlierAnswers: followedUp ? ["Working on private evidenceWorker finished"] : [],
        parentReports: 1,
        attachmentReadable: true,
        messageReadable: true,
        unforwardedDenied: true,
      });
      // A chat can also summarize earlier messages through the utility model.
      const expectedRequests = requests;
      if (shutdown === "busy parent report") expect(workerRequests).toBe(1);
      expect(requests).toBeGreaterThanOrEqual(4);
      // Simulate a crash after the parent durably received the report but before the worker
      // recorded its acknowledgement. Stable completion IDs must suppress a second report.
      const saved = JSON.parse(await readFile(workerFile, "utf8"));
      saved.data.completionDisposition = "notifying";
      await writeFile(workerFile, JSON.stringify(saved));
      const again = await exec(process.execPath, [backend(), "inspect", surface], {
        env: environment,
        timeout: 30_000,
      });
      expect(again.stdout).toContain('"status":"complete","disposition":"notified"');
      expect(requests).toBe(expectedRequests);
      expect(unseenQuestions).toBe(0);
      if (shutdown === "uncertain tool")
        expect(await readFile(join(root, "mutation-count"), "utf8")).toBe("1");
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  },
  90_000,
);
