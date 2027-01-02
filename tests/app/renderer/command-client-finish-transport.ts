import type { ExitEncoded, FromClientEncoded, RequestEncoded } from "effect/rpc/RpcMessage";
import { makeRuntime } from "../../../src/renderer/runtime";
import type { ElectronRpcTransport } from "../../../src/ipc/transport/ElectronRpcTransport";

/** Real renderer runtime/RPC adaptation; only the encoded transport is controlled. */
export function commandClientFinishTransport(
  respond: (request: RequestEncoded) => ExitEncoded<unknown, unknown>,
  afterResponse?: () => void,
) {
  const messages: FromClientEncoded[] = [];
  /** What the window sends by itself, apart from the commands under test. */
  const background = (message: RequestEncoded) =>
    message.tag === "vscodeViews.observeThemes" ||
    message.tag === "application.reportProblem" ||
    message.tag === "application.reportMessage";
  const listeners = new Set<Parameters<ElectronRpcTransport["subscribe"]>[0]>();
  const runtime = makeRuntime({
    send(message) {
      messages.push(message);
      if (message._tag !== "Request") return;
      const exit = background(message)
        ? { _tag: "Success" as const, value: null }
        : respond(message);
      for (const listener of listeners) listener({ _tag: "Exit", requestId: message.id, exit });
      if (!background(message)) afterResponse?.();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  return {
    runtime,
    requests() {
      return messages.filter(
        (message): message is RequestEncoded => message._tag === "Request" && !background(message),
      );
    },
    async [Symbol.asyncDispose]() {
      await runtime.dispose();
    },
  };
}
