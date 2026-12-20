import type { Api, Model, ModelsSimpleStreamOptions, ProviderHeaders } from "@earendil-works/pi-ai";
import { closeOpenAICodexWebSocketSessions } from "@earendil-works/pi-ai/api/openai-codex-responses";
import { Schema } from "effect";
import { FastModePayload, OPENAI_FAST_MODE_SERVICE_TIER, supportsFastMode } from "./fast-mode";

const routingHeader = "x-codex-routing-hint";
// Pi's Codex adapter accepts a backend root, a Codex root or the complete endpoint.
const codexBase = /^https:\/\/chatgpt\.com\/backend-api(?:\/codex(?:\/responses)?)?\/*$/;

function priorityHint(model: Model<Api>, payload: FastModePayload, headers: ProviderHeaders) {
  if (
    model.provider !== "openai-codex" ||
    model.api !== "openai-codex-responses" ||
    !supportsFastMode(model) ||
    !codexBase.test(model.baseUrl) ||
    payload.model !== model.id ||
    payload.service_tier !== OPENAI_FAST_MODE_SERVICE_TIER
  )
    return undefined;

  // Respect caller overrides (including null to remove a header) and Codex's reviewer exclusion.
  for (const [name, value] of Object.entries({ ...model.headers, ...headers })) {
    const key = name.toLowerCase();
    if (key === routingHeader || (key === "x-codex-guardian" && value === "reviewer"))
      return undefined;
  }
  return `model=${model.id};tier=${OPENAI_FAST_MODE_SERVICE_TIER}`;
}

/** One router per Pi runtime. Pi 1.10 resolves auth and transforms headers before onPayload,
 * then builds both transports' headers after it. Use the resolved destination and final body,
 * not the catalog URL or the session's model when another request is in flight. */
export function createCodexFastRouting() {
  const hintedSockets = new Map<string, string>();
  return (
    model: Model<Api>,
    enabled: boolean,
    options: ModelsSimpleStreamOptions,
  ): ModelsSimpleStreamOptions => {
    const session =
      options.transport !== "sse" && options.cacheRetention !== "none"
        ? options.sessionId
        : undefined;
    if (
      model.api !== "openai-codex-responses" ||
      (!enabled && !(session && hintedSockets.has(session)))
    )
      return options;

    let requestHeaders: ProviderHeaders | undefined;
    return {
      ...options,
      async transformHeaders(headers) {
        const transformed = options.transformHeaders
          ? await options.transformHeaders(headers)
          : headers;
        requestHeaders = { ...transformed };
        return requestHeaders;
      },
      async onPayload(payload, selected) {
        const body = (await options.onPayload?.(payload, selected)) ?? payload;
        const hint =
          enabled && requestHeaders && Schema.is(FastModePayload)(body)
            ? priorityHint(selected, body, requestHeaders)
            : undefined;
        if (hint && requestHeaders) requestHeaders[routingHeader] = hint;
        // Pi pools by session/account, not model or tier. Only a new handshake can
        // change the hint. Keep continuation and prompt cache keys intact otherwise.
        if (session && hintedSockets.get(session) !== hint) {
          closeOpenAICodexWebSocketSessions(session);
          if (hint) hintedSockets.set(session, hint);
          else hintedSockets.delete(session);
        }
        return body;
      },
    };
  };
}
