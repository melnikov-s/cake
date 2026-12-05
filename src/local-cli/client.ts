import { readdir } from "node:fs/promises";
import { createConnection } from "node:net";
import { Schema } from "effect";
import type { JsonValue } from "../contracts/serialization/json-contract";
import { discoveryDirectory, hasCode, instanceIdPattern, socketPath } from "./endpoint";
import {
  callTimeoutMs,
  failure,
  maxRequestBytes,
  maxResponseBytes,
  probeTimeoutMs,
  version,
  type Request,
} from "./protocol";

const usage = `Usage: cake [--instance <id>] <command>
  instances                     List running Cake instances
  tools                         List Cake tools and JSON Schemas
  call <operation> [<json>|-]    Call Cake with optional JSON input (- reads stdin)
  call help                     List topics; use <operation>.help or .output-schema

Responses are JSON. Use the instance ID from 'cake instances' when more than one is running.`;

const readFrame = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(version),
      response: Schema.Json,
    }),
  ),
);
const readInstance = Schema.decodeUnknownSync(
  Schema.Struct({
    id: Schema.String.check(Schema.isPattern(instanceIdPattern)),
    pid: Schema.Int,
    profile: Schema.String,
    launch: Schema.Literals(["release", "debug", "preview"]),
    host: Schema.Literals(["local", "remote"]),
  }),
);
const readInput = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);
const failed = Schema.is(Schema.Struct({ ok: Schema.Literal(false) }));
const readToolReply = Schema.decodeUnknownSync(
  Schema.Struct({
    ok: Schema.Boolean,
    command: Schema.optionalKey(Schema.String),
    result: Schema.optionalKey(Schema.Json),
    images: Schema.optionalKey(Schema.Array(Schema.Json)),
    code: Schema.optionalKey(Schema.String),
    error: Schema.optionalKey(Schema.String),
  }),
);

async function exchange(path: string, request: Request, timeoutMs: number) {
  const message = JSON.stringify({ version, ...request });
  if (Buffer.byteLength(message) > maxRequestBytes) throw new Error("Request exceeds 1 MiB.");
  return new Promise<JsonValue>((resolve, reject) => {
    const socket = createConnection({ path });
    const timer = setTimeout(
      () => socket.destroy(new Error("Cake did not reply in time.")),
      timeoutMs,
    );
    let bytes = 0;
    const chunks: Buffer[] = [];
    socket.once("connect", () => socket.end(message));
    socket.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxResponseBytes)
        socket.destroy(new Error("Cake's reply exceeded the transport limit."));
      else chunks.push(chunk);
    });
    socket.once("error", reject);
    socket.once("end", () => {
      try {
        resolve(readFrame(Buffer.concat(chunks, bytes).toString("utf8")).response);
      } catch (error) {
        reject(error);
      }
    });
    socket.once("close", () => {
      clearTimeout(timer);
      reject(new Error("Cake closed the connection without a reply."));
    });
  });
}

async function instances(selected?: string) {
  try {
    const directory = await discoveryDirectory();
    const ids = selected
      ? [selected]
      : (await readdir(directory)).filter((id) => instanceIdPattern.test(id)).sort();
    const candidates = await Promise.all(
      ids.map(async (id) => {
        try {
          const path = await socketPath(directory, id);
          const info = readInstance(await exchange(path, { action: "identify" }, probeTimeoutMs));
          if (info.id !== id) throw new Error("Cake instance identity mismatch.");
          return [{ info, path }];
        } catch (error) {
          // The process might have exited since readdir, including without cleaning up.
          if (hasCode(error, "ENOENT") || hasCode(error, "ECONNREFUSED")) return [];
          throw error;
        }
      }),
    );
    return candidates.flat();
  } catch (error) {
    if (hasCode(error, "ENOENT")) return [];
    throw error;
  }
}

async function inputText(argument: string) {
  if (argument !== "-") return argument;
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maxRequestBytes) throw new Error("Request exceeds 1 MiB.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, bytes).toString("utf8");
}

async function main(args: string[]) {
  let selected: string | undefined;
  if (args[0] === "--instance") {
    selected = args[1];
    if (!selected || !instanceIdPattern.test(selected))
      return failure("invalid-input", "Use the full instance ID from 'cake instances'.");
    args = args.slice(2);
  }
  const [verb, command, inputArg = "{}", ...extra] = args;
  if (
    verb === "instances" || verb === "tools"
      ? args.length !== 1
      : verb !== "call" || !command || command.length > 256 || extra.length > 0
  )
    return failure("invalid-input", "Run 'cake --help' for usage.");
  let input;
  try {
    input = readInput(await inputText(inputArg));
  } catch {
    return failure("invalid-input", "Provide a JSON object of at most 1 MiB.");
  }
  let live;
  try {
    live = await instances(selected);
  } catch {
    return failure(
      "discovery-failed",
      "Cake instance discovery could not be verified. Inspect 'cake instances' or select a known instance ID; no tool was called.",
    );
  }
  if (verb === "instances") return { ok: true, instances: live.map(({ info }) => info) };
  if (live.length === 0)
    return failure(
      "instance-unavailable",
      selected
        ? "The selected Cake instance is not running."
        : "No running Cake instance found. Open Cake and try again.",
    );
  const [target] = live;
  if (live.length > 1 || !target)
    return {
      ...failure(
        "ambiguous-instance",
        "Multiple Cake instances are running. Pass --instance <id>.",
      ),
      instances: live.map(({ info }) => info),
    };
  const operation = verb === "tools" ? "tools.list" : command;
  const request: Request = { action: "call", envelope: { command: operation, input } };
  if (Buffer.byteLength(JSON.stringify({ version, ...request })) > maxRequestBytes)
    return failure("invalid-input", "Request exceeds 1 MiB.");
  try {
    return readToolReply(await exchange(target.path, request, callTimeoutMs));
  } catch {
    return failure(
      "delivery-unknown",
      "Cake did not confirm the tool result. Check state before retrying a write.",
    );
  }
}

const args = process.argv.slice(2);
if (!args.length || (args.length === 1 && args[0] === "--help")) console.log(usage);
else {
  const result = await main(args);
  console.log(JSON.stringify(result));
  if (failed(result) || ("result" in result && failed(result.result))) process.exitCode = 1;
}
