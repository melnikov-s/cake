import { randomBytes } from "node:crypto";
import { mkdir, rmdir } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { Result, Schema } from "effect";
import { cakeToolEnvelopeSchema } from "../contracts/agent/cake-operation";
import { discoveryDirectory } from "./endpoint";
import {
  callTimeoutMs,
  failure,
  maxRequestBytes,
  maxResponseBytes,
  probeTimeoutMs,
  version,
  type InstanceInfo,
  type Envelope,
  type ToolReply,
} from "./protocol";

const requestSchema = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ version: Schema.Literal(version), action: Schema.Literal("identify") }),
    Schema.Struct({
      version: Schema.Literal(version),
      action: Schema.Literal("call"),
      envelope: cakeToolEnvelopeSchema,
    }),
  ]),
);
const parseRequest = Schema.decodeUnknownResult(requestSchema, { onExcessProperty: "error" });

export async function listenForLocalCli(
  info: Omit<InstanceInfo, "id" | "pid">,
  call: (envelope: Envelope, signal: AbortSignal) => Promise<ToolReply>,
) {
  const directory = await discoveryDirectory(true);
  const id = randomBytes(16).toString("hex");
  const instance = join(directory, id);
  const endpoint = join(instance, "s");
  const sockets = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    const abort = new AbortController();
    const receiving = setTimeout(() => socket.destroy(), probeTimeoutMs);
    let operating: ReturnType<typeof setTimeout> | undefined;
    socket.on("close", () => {
      clearTimeout(receiving);
      clearTimeout(operating);
      abort.abort();
      sockets.delete(socket);
    });
    socket.on("error", () => socket.destroy());
    const reply = (result: ToolReply | InstanceInfo) => {
      if (socket.destroyed) return;
      const text = JSON.stringify({ version, response: result });
      socket.end(
        Buffer.byteLength(text) <= maxResponseBytes
          ? text
          : JSON.stringify({
              version,
              response: failure(
                "response-too-large",
                "Cake's reply exceeded the transport limit. Check state before retrying a write.",
              ),
            }),
      );
    };
    let bytes = 0;
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxRequestBytes) socket.destroy();
      else chunks.push(chunk);
    });
    socket.once("end", () => {
      if (socket.destroyed) return;
      clearTimeout(receiving);
      operating = setTimeout(() => socket.destroy(), callTimeoutMs);
      const request = parseRequest(Buffer.concat(chunks, bytes).toString("utf8"));
      if (Result.isFailure(request))
        return reply(
          failure("invalid-request", "Expected a Cake CLI v1 request, with no caller claims."),
        );
      if (request.success.action === "identify")
        return reply({ ...info, id, pid: process.pid } satisfies InstanceInfo);
      void call(request.success.envelope, abort.signal)
        .then(reply)
        .catch(() => {
          reply(
            failure(
              "call-failed",
              "Cake could not finish the tool call. Check state before retrying a write.",
            ),
          );
        });
    });
  });
  server.maxConnections = 16;
  await mkdir(instance, { mode: 0o700 });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(endpoint, resolve);
    });
  } catch (cause) {
    await rmdir(instance);
    throw cause;
  }
  return async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    await rmdir(instance);
  };
}
