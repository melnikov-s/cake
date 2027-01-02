import { artifactStateWireError } from "../../contracts/widgets/artifact-state-wire";
import type { InlineWidgetCapability } from "../../contracts/widgets/inline-widget-contract";
import { widgetThemeColorTokens, widgetThemeFontTokens } from "../../utils/widget-theme";
import { widgetTokenPlaceholder, type SavedRuntime } from "./inline-widget-frame-document";
import { widgetSdkBridge, widgetSdkReactBridge } from "./widget-sdk";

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

/** The script that gives an open widget its connection to Cake. */
export function inlineWidgetRuntime(token: string, capability: InlineWidgetCapability) {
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
  globalThis.cakeArtifact = Object.freeze({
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
  addEventListener("DOMContentLoaded", () => { globalThis.cakeArtifact.read().catch(() => undefined); });
  `
      : ""
  }
  ${capability === "artifact" ? speechBridge + widgetSdkReactBridge : ""}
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

const savedRuntimeStart = `<script>\n(() => {\n  const token = "${widgetTokenPlaceholder}";\n`;
const scriptEnd = "</script>";

/**
 * Finds the script that Cake saved inside widgets before it added the current one at opening. Only
 * the compiler wrote the head, so what the widget itself contains can't be taken for it. Undefined
 * for a document that looks different: it keeps what it has.
 */
export function findSavedRuntime(
  document: string,
): (SavedRuntime & { readonly capability: InlineWidgetCapability }) | undefined {
  const to = document.indexOf("</head>");
  const from = document.indexOf("<script>");
  if (from < 0 || from > to) return undefined;
  const script = document.slice(from, to);
  if (
    !script.startsWith(savedRuntimeStart) ||
    script.indexOf(scriptEnd) !== script.length - scriptEnd.length
  )
    return undefined;
  const capability = script.includes("globalThis.__cakeArtifactBridge = ")
    ? "artifact"
    : script.includes("globalThis.cakeRequest = ")
      ? "request"
      : "display";
  return { from, to, capability };
}
