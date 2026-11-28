import { Context, type Effect } from "effect";
import type { JsonObject, JsonValue } from "../../contracts/serialization/json-contract";
import type { BrowserError } from "../../contracts/browser/browser-errors";

export interface BrowserState {
  readonly sessionId: string;
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly inspecting: boolean;
}

export interface BrowserBounds {
  readonly sessionId: string;
  readonly visible: boolean;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type BrowserAction = "back" | "forward" | "reload" | "stop";

import type { BrowserActionResult } from "../../contracts/browser/browser-action-result";

export interface BrowserService {
  readonly open: (
    connectionId: number,
    input: { readonly sessionId: string; readonly url?: string; readonly startupUrl?: string },
    document?: AbortSignal,
  ) => Effect.Effect<BrowserState, BrowserError>;
  readonly closeSession: (
    connectionId: number,
    sessionId: string,
  ) => Effect.Effect<void, BrowserError>;
  readonly state: (
    connectionId: number,
    sessionId: string,
  ) => Effect.Effect<BrowserState, BrowserError>;
  readonly updateBounds: (
    connectionId: number,
    bounds: BrowserBounds,
  ) => Effect.Effect<BrowserState, BrowserError>;
  readonly navigate: (
    connectionId: number,
    sessionId: string,
    url: string,
  ) => Effect.Effect<BrowserState, BrowserError>;
  readonly action: (
    connectionId: number,
    sessionId: string,
    action: BrowserAction,
  ) => Effect.Effect<BrowserState, BrowserError>;
  readonly inspect: (
    connectionId: number,
    sessionId: string,
  ) => Effect.Effect<BrowserState, BrowserError>;
  /** Native endpoint used only by the bound remote desktop recipient. */
  readonly nativeEnter: (
    connectionId: number,
    sessionId: string,
    workingDirectory: string,
    startupUrl?: string,
  ) => Effect.Effect<void, BrowserError>;
  readonly nativeCdp: (
    connectionId: number,
    sessionId: string,
    method: string,
    params: JsonObject,
    timeoutMs?: number,
  ) => Effect.Effect<BrowserActionResult<JsonValue>, BrowserError>;
  readonly nativeEvents: (
    connectionId: number,
    sessionId: string,
    methods: ReadonlyArray<string>,
    limit: number,
    clear: boolean,
  ) => Effect.Effect<BrowserActionResult<JsonValue>, BrowserError>;
  readonly enterProjectBrowser: (
    sessionId: string,
    workingDirectory: string,
    startupUrl?: string,
  ) => Effect.Effect<void, BrowserError>;
  readonly sendProjectCdp: (
    sessionId: string,
    workingDirectory: string,
    method: string,
    params: JsonObject,
    timeoutMs?: number,
  ) => Effect.Effect<BrowserActionResult<JsonValue>, BrowserError>;
  readonly takeProjectCdpEvents: (
    sessionId: string,
    workingDirectory: string,
    methods: ReadonlyArray<string>,
    limit: number,
    clear: boolean,
  ) => Effect.Effect<BrowserActionResult<JsonValue>, BrowserError>;
  readonly closeForWindow: (ownerId: number) => Effect.Effect<void>;
}

/** Owns persistent Chromium views and Chrome DevTools Protocol access. */
export class Browser extends Context.Service<Browser, BrowserService>()(
  "cake/services/browser/Browser",
) {}
