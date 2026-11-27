import { randomUUID } from "node:crypto";
import type { StreamOptions } from "@earendil-works/pi-ai";
import { Predicate } from "effect";
import type {
  RequestInspectionEntry,
  RequestInspectionHistory,
  RequestInspectionPayload,
} from "../../contracts/conversations/request-inspection";

import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";

type CapturedEntry = { -readonly [K in keyof RequestInspectionEntry]: RequestInspectionEntry[K] };
interface ChatHistory {
  entries: Map<string, CapturedEntry>;
  evicted: number;
}

const MAX_CHAT_HISTORIES = 32;
const MAX_ENTRIES_PER_CHAT = 40;
const MAX_BODY_BYTES = 16 * 1024 * 1024;

const PAYLOAD_LIMITATION =
  "Provider onPayload object, NOT an exact serialized outbound body. WebSocket/Bedrock/custom transports and their internal retries are not observable through Pi's fetch hook. Binary values are represented as base64. Provider-internal context is not observable.";

/** One backend-lifetime diagnostic cache. Effect Cache's entry capacity cannot enforce a
 * shared byte budget or evict bodies independently of metadata. SDK writes are synchronous. */
export function createRequestInspectionHistory(
  maxEntries = MAX_ENTRIES_PER_CHAT,
  maxBytes = MAX_BODY_BYTES,
  maxChats = MAX_CHAT_HISTORIES,
) {
  const chats = new Map<string, ChatHistory>();
  const bodies = new Map<CapturedEntry, string>();
  let retainedBytes = 0;
  const removeBody = (entry: CapturedEntry) => {
    if (bodies.delete(entry)) retainedBytes -= entry.byteSize;
  };
  const clear = (sessionId = CAKE_CHAT_SESSION_ID) => {
    const chat = chats.get(sessionId);
    if (!chat) return;
    chats.delete(sessionId);
    for (const entry of chat.entries.values()) removeBody(entry);
    chat.entries.clear();
  };
  const touch = (sessionId: string, chat: ChatHistory) => {
    chats.delete(sessionId);
    chats.set(sessionId, chat);
    if (chats.size > maxChats) {
      const oldest = chats.keys().next().value;
      if (oldest !== undefined) clear(oldest);
    }
  };
  const list = (sessionId = CAKE_CHAT_SESSION_ID): RequestInspectionHistory => {
    const chat = chats.get(sessionId);
    return {
      entries: chat ? Array.from(chat.entries.values(), (entry) => ({ ...entry })) : [],
      evicted: chat?.evicted ?? 0,
      maxEntries,
      maxBytes,
    };
  };
  const get = (
    id: string,
    sessionId = CAKE_CHAT_SESSION_ID,
  ): RequestInspectionPayload | undefined => {
    const entry = chats.get(sessionId)?.entries.get(id);
    if (!entry) return undefined;
    const raw = bodies.get(entry);
    return raw === undefined ? { entry: { ...entry } } : { entry: { ...entry }, raw };
  };
  const begin = (
    sessionId: string,
    model: { provider: string; id: string; api: string },
    options?: StreamOptions,
    fastMode = false,
    purpose: RequestInspectionEntry["purpose"] = "coordinator",
  ) => {
    const callId = randomUUID();
    const chat = chats.get(sessionId) ?? { entries: new Map<string, CapturedEntry>(), evicted: 0 };
    touch(sessionId, chat);
    // Clear or history eviction detaches this bucket, invalidating all its in-flight captures.
    const isCurrent = () => chats.get(sessionId) === chat;
    let attempt = 0;
    let observed = false;
    const settings = JSON.stringify({
      temperature: options?.temperature,
      maxTokens: options?.maxTokens,
      transport: options?.transport,
      cacheRetention: options?.cacheRetention,
      timeoutMs: options?.timeoutMs,
      maxRetries: options?.maxRetries,
      fastMode,
      // Settings are a whitelist; never serialize options containing auth/headers/env.
      reasoning: options && "reasoning" in options ? options.reasoning : undefined,
    });
    const add = (
      boundary: RequestInspectionEntry["boundary"],
      raw: string | undefined,
      limitation?: string,
    ) => {
      const id = randomUUID();
      if (!isCurrent()) return id;
      observed = true;
      touch(sessionId, chat);
      const byteSize = raw === undefined ? 0 : Buffer.byteLength(raw);
      if (byteSize > maxBytes) {
        raw = undefined;
        limitation =
          `${limitation ?? ""} Full body exceeds the ${maxBytes}-byte local retention limit and was not retained. This record cannot be exported as an exact body.`.trim();
      }
      const entry: CapturedEntry = {
        id,
        callId,
        sessionId,
        capturedAt: new Date().toISOString(),
        provider: model.provider,
        modelId: model.id,
        api: model.api,
        purpose,
        boundary,
        state: boundary === "http-body" ? "sent" : "assembled",
        attempt: boundary === "http-body" ? ++attempt : 0,
        byteSize,
        settings,
      };
      if (limitation !== undefined) entry.limitation = limitation;
      chat.entries.set(id, entry);
      if (raw !== undefined) {
        bodies.set(entry, raw);
        retainedBytes += byteSize;
      }
      if (chat.entries.size > maxEntries) {
        const oldest = chat.entries.values().next().value;
        if (oldest) {
          removeBody(oldest);
          chat.entries.delete(oldest.id);
          chat.evicted += 1;
        }
      }
      for (const oldest of bodies.keys()) {
        if (retainedBytes <= maxBytes) break;
        removeBody(oldest);
        oldest.limitation =
          `${oldest.limitation ?? ""} Full body was evicted by the shared local retention budget. Exact body export is unavailable.`.trim();
      }
      return id;
    };
    const update = (id: string, state: RequestInspectionEntry["state"], status?: number) => {
      if (!isCurrent()) return;
      const entry = chat.entries.get(id);
      if (!entry) return;
      entry.state = state;
      if (status !== undefined) entry.status = status;
    };
    return {
      payload(payload: unknown) {
        try {
          const raw = JSON.stringify(payload, (_key, value: unknown) =>
            value instanceof Uint8Array
              ? { encoding: "base64", data: Buffer.from(value).toString("base64") }
              : value,
          );
          add("provider-payload", raw, PAYLOAD_LIMITATION);
        } catch {
          add(
            "provider-payload",
            undefined,
            "Provider payload could not be serialized; context is unavailable.",
          );
        }
      },
      fetch(delegate: typeof globalThis.fetch = globalThis.fetch): typeof globalThis.fetch {
        // These pinned Pi adapters explicitly reject non-global fetch implementations.
        // Leave their transport unchanged and retain only the labelled onPayload capture.
        if (["google-generative-ai", "google-vertex"].includes(model.api)) return delegate;
        return async (input, init) => {
          // Read a clone only. Never consume, replace or reserialize the request sent to the SDK.
          let raw: string | undefined;
          let limitation: string | undefined =
            delegate === globalThis.fetch
              ? undefined
              : "HTTP body entering a supplied custom fetch delegate. Any downstream transformations by that delegate are not observable; this is not certified as the final provider body.";
          try {
            if (Predicate.isString(init?.body)) raw = init.body;
            else if (input instanceof Request && init?.body === undefined)
              raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
                await input.clone().arrayBuffer(),
              );
            else
              limitation =
                "Non-text HTTP body is not inspectable by this adapter; exact raw export unavailable.";
          } catch {
            limitation = "HTTP body could not be read; exact raw export unavailable.";
          }
          const id = add("http-body", raw, limitation);
          try {
            const response = await delegate(input, init);
            update(id, response.ok ? "sent" : "failed", response.status);
            return response;
          } catch (error) {
            update(id, "failed");
            throw error;
          }
        };
      },
      settle(failed: boolean) {
        if (!isCurrent()) return;
        if (!observed)
          add(
            "provider-payload",
            undefined,
            "This Pi provider did not invoke payload or fetch observation hooks. No outbound context was captured; its requests and retries are unavailable.",
          );
        for (const entry of chat.entries.values()) {
          if (entry.callId === callId && entry.state !== "failed")
            entry.state = failed ? "failed" : "completed";
        }
      },
    };
  };
  return { list, get, clear, begin };
}
export type RequestInspection = ReturnType<typeof createRequestInspectionHistory>;
