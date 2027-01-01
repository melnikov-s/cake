import { widgetThemeColorTokens, widgetThemeFontTokens } from "../../utils/widget-theme";
import { dirname } from "node:path";
import { TextEncoder } from "node:util";
import { fileURLToPath } from "node:url";
import { build, type Message, type Plugin } from "esbuild";
import { readPrototypeSource, prototypeModuleSpecifier } from "./prototype-source";
import {
  widgetPackageResolver,
  type WidgetBrowserAsset,
  type WidgetCompileOptions,
} from "./widget-package-resolver";

export type InlineWidgetLanguage = "html" | "react";
export type InlineWidgetCapability = "display" | "artifact" | "request";

export interface CompiledInlineWidgetDocument {
  document: string;
  token: string;
  assets?: ReadonlyArray<WidgetBrowserAsset>;
  /** Set for saved output: the same bytes every time it is opened, with a placeholder as token. */
  output?: { readonly digest: string; readonly document: Uint8Array };
}

import { artifactStateWireError } from "../../contracts/widgets/artifact-state-wire";
import { widgetSdkBridge, widgetSdkHooks } from "./widget-sdk";

const cakeModuleResolveDirectory = dirname(fileURLToPath(import.meta.url));

const maximumSourceBytes = 1_048_576;

function diagnostics(messages: Message[]) {
  return messages.map((message) => {
    const location = message.location
      ? `${message.location.line}:${message.location.column + 1} `
      : "";
    return `${location}${message.text}`;
  });
}

/** Read-aloud through Cake's configured speech output. The host chunks long text and
 * reports which chunk is audible; ids are per-frame and increase, so states for a
 * superseded utterance settle its promise without disturbing the newer one. */
const speechBridge = `
  const speechListeners = new Set();
  const speechPending = new Map();
  let speechRequest = 0;
  let speechSnapshot = Object.freeze({ id: null, status: "idle", chunk: 0, chunks: 0, start: 0, end: 0, error: null });
  addEventListener("message", (event) => {
    const message = event.data;
    if (event.source !== parent || message?.source !== "cake-widget-host" || message.token !== token || message.type !== "speech-state") return;
    const state = message.value;
    const current = Number(state.id);
    for (const [id, operation] of speechPending) {
      if (Number(id) < current) operation.resolve();
      else if (Number(id) > current) continue;
      else if (state.status === "error") operation.reject(new Error(state.error || "Speech failed"));
      else if (state.status === "ended" || state.status === "idle") operation.resolve();
      else continue;
      speechPending.delete(id);
    }
    if (current < speechRequest) return;
    speechSnapshot = Object.freeze({ ...state });
    for (const listener of speechListeners) listener();
  });
  const speechControl = (action) => send("speech", { action });
  globalThis.cakeSpeech = Object.freeze({
    speak(text, options = {}) {
      text = String(text ?? "");
      const from = options.from ?? 0;
      if (text.length > 500000) return Promise.reject(new Error("cakeSpeech.speak text exceeds 500000 characters"));
      if (!Number.isInteger(from) || from < 0) return Promise.reject(new Error("cakeSpeech.speak from must be a nonnegative integer"));
      const id = String(++speechRequest);
      return new Promise((resolve, reject) => {
        speechPending.set(id, { resolve, reject });
        send("speech", { action: "speak", id, text, from });
      });
    },
    pause: () => speechControl("pause"),
    resume: () => speechControl("resume"),
    stop: () => speechControl("stop"),
    getSnapshot: () => speechSnapshot,
    subscribe(listener) { speechListeners.add(listener); return () => speechListeners.delete(listener); },
  });`;

const useSpeechHook =
  "export function useSpeech() { const speech = globalThis.cakeSpeech; const snapshot = useSyncExternalStore(speech.subscribe, speech.getSnapshot, speech.getSnapshot); return { ...snapshot, speak: speech.speak, pause: speech.pause, resume: speech.resume, stop: speech.stop }; }";

function runtimeBridge(token: string, capability: InlineWidgetCapability) {
  return `<script>
(() => {
  const token = ${JSON.stringify(token)};
  const applyTheme = (theme) => {
    if (!theme || (theme.colorScheme !== "light" && theme.colorScheme !== "dark")) return;
    document.documentElement.style.colorScheme = theme.colorScheme;
    document.documentElement.dataset.theme = theme.colorScheme;
    for (const name of ${JSON.stringify(widgetThemeColorTokens)}) {
      const value = theme.tokens?.[name];
      if (typeof value === "string" && CSS.supports("color", value)) document.documentElement.style.setProperty("--" + name, value);
    }
    for (const name of ${JSON.stringify(widgetThemeFontTokens)}) {
      const value = theme.tokens?.[name];
      if (typeof value === "string" && CSS.supports("font-family", value)) document.documentElement.style.setProperty("--" + name, value);
    }
  };
  const applyPresentation = (value) => {
    applyTheme(value?.theme);
    if (value?.sizing === "viewport" || value?.sizing === "content") document.documentElement.dataset.sizing = value.sizing;
    if (value?.presentation === "inline" || value?.presentation === "workspace") document.documentElement.dataset.presentation = value.presentation;
  };
  try {
    const initial = new URLSearchParams(location.hash.slice(1)).get("cake-widget");
    if (initial) applyPresentation(JSON.parse(initial));
  } catch {}
  addEventListener("message", (event) => {
    const message = event.data;
    if (event.source !== parent || message?.source !== "cake-widget-host" || message.token !== token || message.type !== "presentation") return;
    applyPresentation(message.value);
  });
  const send = (type, value) => parent.postMessage({ source: "cake-inline-widget", token, type, value }, "*");
  addEventListener("error", (event) => send("error", event.error?.stack || event.message || "Widget runtime error"));
  addEventListener("unhandledrejection", (event) => send("error", event.reason?.stack || String(event.reason || "Unhandled widget rejection")));
  ${capability === "request" ? `globalThis.cakeRequest = Object.freeze({ submit: (value) => send("submit", value), cancel: () => send("cancel", true) });` : ""}
  ${
    capability === "artifact"
      ? `
  addEventListener("pointerdown", () => send("artifact-interaction", true), true);
  addEventListener("focusin", () => send("artifact-interaction", true), true);
  const stateWireError = ${artifactStateWireError.toString()};
  const contextListeners = new Set();
  let contextSnapshot = null;
  let contextJson;
  let resolveContext;
  const contextReady = new Promise((resolve) => { resolveContext = resolve; });
  addEventListener("message", (event) => {
    const message = event.data;
    if (event.source !== parent || message?.source !== "cake-artifact-host" || message.token !== token || message.type !== "context") return;
    const json = JSON.stringify(message.value);
    if (json === contextJson) return;
    contextJson = json;
    const value = message.value;
    contextSnapshot = value === null ? null : Object.freeze({ ...value, project: value.project && Object.freeze(value.project), session: value.session && Object.freeze(value.session) });
    resolveContext();
    for (const listener of contextListeners) listener(contextSnapshot);
  });
  const stateListeners = new Set();
  const statePending = new Map();
  let stateRequestId = 0;
  let stateSnapshot = Object.freeze({ hydrated: false, version: 0, value: null, error: null });
  const publishState = (next) => { stateSnapshot = Object.freeze(next); for (const listener of stateListeners) listener(); };
  const requestState = (type, value, quiet = false) => new Promise((resolve, reject) => {
    const id = String(++stateRequestId);
    const timeout = setTimeout(() => {
      statePending.delete(id);
      const error = "Artifact state host is disconnected";
      publishState({ ...stateSnapshot, hydrated: false, error });
      reject(new Error(error));
    }, 15000);
    statePending.set(id, { resolve, reject, timeout, quiet });
    try { send(type, { id, ...value }); }
    catch (error) { clearTimeout(timeout); statePending.delete(id); reject(error); }
  });
  addEventListener("message", (event) => {
    const message = event.data;
    if (event.source !== parent || message?.source !== "cake-artifact-host" || message.token !== token) return;
    if (message.type === "state") {
      const state = message.value;
      if (state.version < stateSnapshot.version) return;
      publishState({ hydrated: true, version: state.version, value: state.value, error: null });
    }
    if (message.type === "state-error") publishState({ ...stateSnapshot, hydrated: false, error: message.value });
    if (message.type === "state-result") {
      const operation = statePending.get(message.value.id);
      if (!operation) return;
      clearTimeout(operation.timeout);
      statePending.delete(message.value.id);
      if (message.value.ok) {
        const state = message.value.state;
        if (state.version >= stateSnapshot.version) publishState({ hydrated: true, version: state.version, value: state.value, error: null });
        operation.resolve(state);
      } else {
        const error = message.value.error || "Artifact state operation failed";
        // A refused update says nothing about the saved state, so other saves can go on.
        if (!operation.quiet) publishState({ ...stateSnapshot, error });
        operation.reject(Object.assign(new Error(error), message.value.conflict && { conflict: Object.freeze(message.value.conflict) }));
      }
    }
  });
  const callPending = new Map();
  let callRequestId = 0;
  const requestCall = (type, value) => new Promise((resolve, reject) => {
    const id = String(++callRequestId);
    callPending.set(id, { resolve, reject });
    try { send(type, { id, ...value }); }
    catch (error) { callPending.delete(id); reject(error); }
  });
  addEventListener("message", (event) => {
    const message = event.data;
    if (event.source !== parent || message?.source !== "cake-artifact-host" || message.token !== token || message.type !== "call-result") return;
    const operation = callPending.get(message.value.id);
    if (!operation) return;
    callPending.delete(message.value.id);
    if (message.value.ok) operation.resolve(message.value.result);
    else operation.reject(new Error(message.value.error || "Artifact operation failed"));
  });
  ${widgetSdkBridge}
  globalThis.cakeArtifact = globalThis.__cakeArtifactBridge = Object.freeze({
    cake: globalThis.cake,
    getContext: () => contextSnapshot,
    getView: currentView,
    subscribeContext(listener) { contextListeners.add(listener); return () => contextListeners.delete(listener); },
    callTool: (name, input = {}) => requestCall("artifact-tool-call", { name, input }),
    getSnapshot: () => stateSnapshot,
    subscribe(listener) { stateListeners.add(listener); return () => stateListeners.delete(listener); },
    read: () => requestState("artifact-state-read", {}),
    replace(value, expectedVersion = stateSnapshot.version) {
      const invalid = stateWireError(value);
      if (invalid) return Promise.reject(new Error("Invalid artifact state: " + invalid));
      if (!stateSnapshot.hydrated || stateSnapshot.error) return Promise.reject(new Error("Artifact state is not hydrated; read before saving"));
      return requestState("artifact-state-replace", { value, expectedVersion }).catch(async (error) => { await requestState("artifact-state-read", {}).catch(() => undefined); throw error; });
    },
    update(edits, expectedVersion = stateSnapshot.version, initialValue) {
      const first = expectedVersion === 0 && initialValue !== undefined;
      const invalid = first && stateWireError(initialValue) || Array.isArray(edits) && edits.map((edit) => edit?.op === "set" && stateWireError(edit.value)).find(Boolean);
      if (invalid) return Promise.reject(new Error("Invalid artifact state update: " + invalid));
      if (!stateSnapshot.hydrated || stateSnapshot.error) return Promise.reject(new Error("Artifact state is not hydrated; read before saving"));
      return requestState("artifact-state-update", { edits, expectedVersion, ...(first && { initial: initialValue }) }, true).catch(async (error) => { await requestState("artifact-state-read", {}).catch(() => undefined); throw error; });
    },
  });
  addEventListener("DOMContentLoaded", () => { globalThis.__cakeArtifactBridge.read().catch(() => undefined); });
  `
      : ""
  }
  ${capability === "artifact" ? speechBridge : ""}
  addEventListener("DOMContentLoaded", () => {
    const startedAt = performance.now();
    let changedAt = startedAt;
    const reportSize = () => {
      changedAt = performance.now();
      const root = document.documentElement;
      // Fractional iframe sizes can round scrollHeight one pixel above
      // clientHeight without content overflow. Treating that as overflow pins
      // the old viewport height forever after content shrinks.
      send("height", Math.ceil(root.scrollHeight > root.clientHeight + 1 ? root.scrollHeight : root.getBoundingClientRect().height));
    };
    const resize = new ResizeObserver(reportSize);
    const mutations = new MutationObserver(() => { changedAt = performance.now(); });
    resize.observe(document.documentElement);
    if (document.body) resize.observe(document.body);
    mutations.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    reportSize();
    Promise.resolve(document.fonts?.ready).catch(() => undefined).finally(() => {
      const settle = () => {
        const now = performance.now();
        if ((now - startedAt >= 600 && now - changedAt >= 200) || now - startedAt >= 2500) {
          mutations.disconnect();
          document.documentElement.dataset.cakeWidgetReady = "true";
          send("ready", true);
          return;
        }
        setTimeout(settle, 50);
      };
      setTimeout(settle, 50);
    });
  });
})();
</script>`;
}

function documentShell(
  token: string,
  body: string,
  capability: InlineWidgetCapability,
  scrollbarStyles: string,
) {
  // System-color defaults keep standalone review captures readable without
  // inventing a second Cake palette; the host overrides these before paint.
  const defaults = widgetThemeColorTokens
    .map((name) => {
      const value =
        name.endsWith("foreground") || name === "foreground"
          ? "CanvasText"
          : ["border", "input"].includes(name)
            ? "GrayText"
            : [
                  "accent",
                  "ring",
                  "primary",
                  "success",
                  "warning",
                  "attention",
                  "destructive",
                ].includes(name)
              ? "Highlight"
              : "Canvas";
      return `--${name}:${value}`;
    })
    .join(";");
  // Generated documents cannot inherit CSS across their opaque origin. These base
  // element rules consume the host's live tokens, never a second hardcoded palette.
  const sizing = capability === "request" ? "content" : "viewport";
  return `<!doctype html><html data-sizing="${sizing}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{${defaults};--font-sans:system-ui,sans-serif;--font-mono:monospace}html{color-scheme:light dark;font:14px/1.5 var(--font-sans,system-ui),sans-serif;background:transparent}body{min-width:0;margin:0;padding:16px;overflow:auto;color:var(--foreground,CanvasText);background:var(--background,Canvas)}html[data-presentation="inline"] body{padding:0;background:transparent}html[data-sizing="viewport"],html[data-sizing="viewport"] body,html[data-sizing="viewport"] #cake-widget-root{height:100%;min-height:0}code,pre,kbd{font-family:var(--font-mono,monospace)}*,*::before,*::after{box-sizing:border-box}body>*{max-width:100%}#cake-widget-root{min-width:0;max-width:100%}:where(h1,h2,h3,h4,h5,h6,p,span,a,button,label,legend,th,td){overflow-wrap:anywhere}img,svg,video,canvas{max-width:100%;height:auto}button,input,select,textarea{max-width:100%;font:inherit}</style><style>${scrollbarStyles}</style>${runtimeBridge(token, capability)}</head><body>${body}</body></html>`;
}

function widgetModulePlugin(source: string): Plugin {
  const prototype = readPrototypeSource(source);
  const modules = new Map(
    prototype
      ? [prototype.chooser, ...prototype.options, ...prototype.shared].map((module) => [
          prototypeModuleSpecifier(module.id),
          module.source,
        ])
      : [],
  );
  return {
    name: "cake-inline-widget",
    setup(builder) {
      builder.onResolve({ filter: /^cake:inline-widget$/ }, () => ({
        path: "widget.tsx",
        namespace: "cake-widget",
      }));
      builder.onResolve({ filter: /^@cake\/artifact-sdk$/ }, () => ({
        path: "artifact-sdk.ts",
        namespace: "cake-artifact-sdk",
      }));
      builder.onLoad({ filter: /.*/, namespace: "cake-artifact-sdk" }, () => ({
        loader: "ts",
        contents: [
          'import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";',
          "const bridge = globalThis.__cakeArtifactBridge;",
          'if (!bridge) throw new Error("@cake/artifact-sdk is only available in artifact widgets");',
          "export function useArtifact() { const snapshot = useSyncExternalStore(bridge.subscribe, bridge.getSnapshot, bridge.getSnapshot); const context = useSyncExternalStore(bridge.subscribeContext, bridge.getContext, bridge.getContext); const replace = useCallback((value, expectedVersion = snapshot.version) => bridge.replace(value, expectedVersion), [snapshot.version]); const update = useCallback((edits, expectedVersion = snapshot.version, initialValue) => bridge.update(edits, expectedVersion, initialValue), [snapshot.version]); return { ...snapshot, context, read: bridge.read, replace, update, callTool: bridge.callTool, cake: bridge.cake }; }",
          "export function useArtifactState(initialValue = null) {",
          "  const snapshot = useSyncExternalStore(bridge.subscribe, bridge.getSnapshot, bridge.getSnapshot);",
          "  const save = useCallback((value) => bridge.replace(value, snapshot.version), [snapshot.version]);",
          "  const initial = useRef(initialValue);",
          "  initial.current = initialValue;",
          "  const update = useCallback((edits, expectedVersion = snapshot.version) => bridge.update(edits, expectedVersion, initial.current), [snapshot.version]);",
          "  return { value: snapshot.version === 0 ? initialValue : snapshot.value, hydrated: snapshot.hydrated, version: snapshot.version, error: snapshot.error, save, update, reload: bridge.read };",
          "}",
          ...widgetSdkHooks,
          useSpeechHook,
        ].join("\n"),
        resolveDir: cakeModuleResolveDirectory,
      }));
      builder.onResolve({ filter: /^cake:prototype\// }, ({ path }) => {
        if (!modules.has(path)) throw new Error(`Missing prototype source module: ${path}`);
        return { path, namespace: "cake-prototype" };
      });
      builder.onLoad({ filter: /.*/, namespace: "cake-prototype" }, ({ path }) => ({
        contents: modules.get(path),
        loader: "tsx",
        resolveDir: process.cwd(),
      }));
      builder.onLoad({ filter: /.*/, namespace: "cake-widget" }, () => ({
        contents: prototype ? prototype.chooser.source : source,
        loader: "tsx",
        resolveDir: process.cwd(),
      }));
    },
  };
}

export async function compileInlineWidget(
  language: InlineWidgetLanguage,
  source: string,
  capability: InlineWidgetCapability = "display",
  options: WidgetCompileOptions & { scrollbarStyles?: string } = {},
): Promise<CompiledInlineWidgetDocument> {
  if (new TextEncoder().encode(source).byteLength > maximumSourceBytes)
    throw new Error("Inline widget source exceeds the 1 MB limit");
  const token = crypto.randomUUID();
  // Native fixture runners supply the same stylesheet without requiring Vite raw-import hooks.
  const scrollbarStyles =
    options.scrollbarStyles ?? (await import("../../utils/scrollbars.css?raw")).default;
  if (language === "html")
    return { token, document: documentShell(token, source, capability, scrollbarStyles) };

  const packages = await widgetPackageResolver(options, token);
  // See the virtual widget SDK above: avoid host import rewriting inside this source.
  const entry = [
    'import React from "react";',
    'import { createRoot } from "react-dom/client";',
    'import Widget from "cake:inline-widget";',
    'const host = document.getElementById("cake-widget-root");',
    'if (typeof Widget !== "function") throw new Error("A cake-react widget must default-export one React component");',
    `createRoot(host).render(React.createElement(Widget, ${capability === "request" ? "globalThis.cakeRequest" : "undefined"}));`,
  ].join("\n");
  if (capability !== "artifact" && source.includes("@cake/artifact-sdk"))
    throw new Error("@cake/artifact-sdk is available only to artifact widgets");
  const widgetModules = widgetModulePlugin(source);
  const result = await build({
    stdin: {
      contents: entry,
      loader: "tsx",
      resolveDir: process.cwd(),
      sourcefile: "cake-widget-entry.tsx",
    },
    bundle: true,
    minify: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    plugins: [packages.plugin, widgetModules],
    outfile: "widget.js",
    conditions: ["browser", "production"],
    define: { "process.env.NODE_ENV": '"production"' },
    loader: {
      ".png": "dataurl",
      ".jpg": "dataurl",
      ".jpeg": "dataurl",
      ".gif": "dataurl",
      ".svg": "dataurl",
      ".webp": "dataurl",
      ".woff": "dataurl",
      ".woff2": "dataurl",
      ".ttf": "dataurl",
      ".otf": "dataurl",
    },
    logLevel: "silent",
  }).catch((error: unknown) => {
    const messages = isBuildFailure(error)
      ? diagnostics(error.errors)
      : [error instanceof Error ? error.message : String(error)];
    throw new Error(messages.join("\n"));
  });
  const javascript = result.outputFiles.find((file) => file.path.endsWith(".js"))?.text;
  const css = result.outputFiles.find((file) => file.path.endsWith(".css"))?.text ?? "";
  if (!javascript) throw new Error("Cake did not produce an inline React widget bundle");
  return {
    token,
    assets: packages.assets,
    document: documentShell(
      token,
      `<style>${css.replaceAll("</style", "<\\/style")}</style><div id="cake-widget-root"></div><script>${javascript.replaceAll("</script", "<\\/script")}</script>`,
      capability,
      scrollbarStyles,
    ),
  };
}

interface InlineWidgetBuildFailure {
  errors: Message[];
}

function isBuildFailure(error: unknown): error is InlineWidgetBuildFailure {
  return (
    typeof error === "object" && error !== null && "errors" in error && Array.isArray(error.errors)
  );
}
