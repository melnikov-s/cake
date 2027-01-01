/** Injected inside the artifact sandbox after its request/state/context bridges exist. */
export const widgetSdkBridge = `
  const updateListeners = new Map();
  let subscriptionId = 0;
  addEventListener("message", (event) => {
    const message = event.data;
    if (event.source !== parent || message?.source !== "cake-artifact-host" || message.token !== token || message.type !== "widget-update") return;
    const listener = updateListeners.get(message.value.id);
    if (listener) listener(message.value.update);
  });
  const subscribeUpdate = async (kind, options, listener) => {
    const id = String(++subscriptionId);
    updateListeners.set(id, listener);
    try { await requestCall("widget-subscribe", { subscriptionId: id, kind, ...options }); }
    catch (error) { updateListeners.delete(id); throw error; }
    return () => { updateListeners.delete(id); send("widget-unsubscribe", { subscriptionId: id }); };
  };
  // Cake clears what belonged to the last document of this frame before this one can ask for anything.
  send("view-opened", true);
  let actionHandlers = new Map();
  const setActions = async (actions) => {
    const previous = actionHandlers;
    const next = new Map(actions.map((action) => [action.id, action.onSelect]));
    actionHandlers = next;
    try { await requestCall("view-actions", { actions: actions.map(({ onSelect, ...action }) => action) }); }
    catch (error) { if (actionHandlers === next) actionHandlers = previous; throw error; }
  };
  const runAction = async (id) => {
    try { await actionHandlers.get(id)?.(); }
    catch (error) { send("view-action-failed", { id, error: String(error?.message ?? error).slice(0, 500) }); }
  };
  let toolHandlers = new Map();
  const setTools = async (tools) => {
    const previous = toolHandlers;
    const next = new Map(tools.map((tool) => [tool.name, tool.handler]));
    toolHandlers = next;
    try { await requestCall("view-tools", { tools: tools.map(({ handler, ...tool }) => tool) }); }
    catch (error) { if (toolHandlers === next) toolHandlers = previous; throw error; }
  };
  const runTool = async ({ id, name, input }) => {
    try {
      const handler = toolHandlers.get(name);
      if (!handler) throw new Error("This view no longer offers " + name + ".");
      const value = await handler(input);
      send("view-tool-result", { id, ok: true, result: value === undefined ? null : JSON.parse(JSON.stringify(value)) });
    } catch (error) { send("view-tool-result", { id, ok: false, error: String(error?.message ?? error).slice(0, 2000) }); }
  };
  const dictationListeners = new Set();
  let dictationSnapshot = Object.freeze({ phase: "idle", elapsedMs: 0, words: [], untimed: "", text: "", error: null, unavailable: null });
  // The frame and Cake have different time origins. The fastest message shows the difference best.
  let clockOffset = Infinity;
  let clockSentAt = 0;
  let clockRunning = false;
  const voiceModeListeners = new Set();
  let voiceModeSnapshot = Object.freeze({ on: false, phase: "idle", text: "", words: [], turns: 0, answered: 0, unavailable: null });
  let voiceModeStartedAt = null;
  let turnHandler;
  let clearHandler;
  const chatMessage = ({ text = "", markdown, images = [], userImages = [], repeatImages }) => markdown === undefined
    ? { text, images: [...images] }
    : { text: markdown, images: [...images], format: "markdown", userImages: [...userImages], ...(repeatImages && { repeatImages: [...repeatImages] }) };
  const runTurn = async ({ id, ...turn }) => {
    try {
      if (!turnHandler) throw new Error("This widget has no message for a turn.");
      send("view-voice-mode-turn", { id, ok: true, message: chatMessage(await turnHandler({ id, ...turn })) });
    } catch (error) { send("view-voice-mode-turn", { id, ok: false, error: String(error?.message ?? error).slice(0, 500) }); }
  };
  addEventListener("message", (event) => {
    const message = event.data;
    if (event.source !== parent || message?.source !== "cake-artifact-host" || message.token !== token) return;
    if (message.type === "view-action") void runAction(message.value.id);
    if (message.type === "view-tool-call") void runTool(message.value);
    if (message.type === "voice-mode-turn") void runTurn(message.value);
    if (message.type === "voice-mode-clear") clearHandler?.(message.value);
    if (message.type === "voice-mode-state") {
      const { now, startedAt, ...state } = message.value;
      clockOffset = Math.min(clockOffset, performance.now() - now);
      voiceModeStartedAt = startedAt;
      voiceModeSnapshot = Object.freeze(state);
      for (const listener of voiceModeListeners) listener();
    }
    if (message.type !== "dictation-state") return;
    const { now, running, ...state } = message.value;
    clockOffset = Math.min(clockOffset, performance.now() - now);
    clockSentAt = now;
    clockRunning = running;
    dictationSnapshot = Object.freeze({ ...dictationSnapshot, ...state });
    for (const listener of dictationListeners) listener();
  });
  let viewSnapshot = Object.freeze({ id: null, surface: null, chat: null, canOpenFullscreen: false });
  let viewJson = JSON.stringify(viewSnapshot);
  const currentView = () => {
    const next = { id: contextSnapshot?.openView ?? null, surface: contextSnapshot?.surface ?? null, chat: contextSnapshot?.chat ?? null, canOpenFullscreen: contextSnapshot?.canOpenFullscreen ?? false };
    const json = JSON.stringify(next);
    if (json !== viewJson) { viewJson = json; viewSnapshot = Object.freeze(next); }
    return viewSnapshot;
  };
  const controlDictation = (action) => requestCall("view-dictation", { action });
  const callCake = (command, input = {}) => requestCall("artifact-cake-call", { command, input });
  globalThis.cake = Object.freeze({
    call: callCake,
    tools: Object.freeze({ call: callCake }),
    session: Object.freeze({
      async getCurrent() { await contextReady; return contextSnapshot?.session ?? null; },
      async subscribeCurrent(listener) {
        await contextReady;
        listener(contextSnapshot?.session ?? null);
        let previous = JSON.stringify(contextSnapshot?.session ?? null);
        const receive = (context) => {
          const session = context?.session ?? null;
          const next = JSON.stringify(session);
          if (next !== previous) { previous = next; listener(session); }
        };
        contextListeners.add(receive);
        return () => contextListeners.delete(receive);
      },
    }),
    view: Object.freeze({
      async getCurrent() { await contextReady; return currentView(); },
      async subscribeCurrent(listener) {
        await contextReady;
        let shown = currentView();
        listener(shown);
        const receive = () => {
          if (currentView() !== shown) { shown = viewSnapshot; listener(shown); }
        };
        contextListeners.add(receive);
        return () => contextListeners.delete(receive);
      },
      openFullscreen: () => requestCall("view-fullscreen", {}),
      setTools,
    }),
    actions: Object.freeze({ set: setActions }),
    dictation: Object.freeze({
      start: () => controlDictation("start"),
      pause: () => controlDictation("pause"),
      resume: () => controlDictation("resume"),
      stop: () => controlDictation("stop"),
      cancel: () => controlDictation("cancel"),
      timeAt: (timeStamp = performance.now()) => clockRunning
        ? Math.max(0, dictationSnapshot.elapsedMs + timeStamp - clockOffset - clockSentAt)
        : dictationSnapshot.elapsedMs,
      getSnapshot: () => dictationSnapshot,
      subscribe(listener) { dictationListeners.add(listener); return () => dictationListeners.delete(listener); },
    }),
    voiceMode: Object.freeze({
      start({ onTurn, onClear }) { turnHandler = onTurn; clearHandler = onClear; return requestCall("view-voice-mode"); },
      hold: (active) => send("view-voice-mode-hold", Boolean(active)),
      timeAt: (timeStamp = performance.now()) => voiceModeStartedAt === null
        ? 0
        : Math.max(0, timeStamp - clockOffset - voiceModeStartedAt),
      getSnapshot: () => voiceModeSnapshot,
      subscribe(listener) { voiceModeListeners.add(listener); return () => voiceModeListeners.delete(listener); },
    }),
    chat: Object.freeze({
      send: ({ id = crypto.randomUUID?.() ?? String(Math.random()), text, images }) =>
        requestCall("view-send", { message: { id, ...chatMessage({ text, images }) } }),
      sendMarkdown: ({ id = crypto.randomUUID?.() ?? String(Math.random()), markdown = "", images, userImages }) =>
        requestCall("view-send", { message: { id, ...chatMessage({ markdown, images, userImages }) } }),
    }),
    composer: Object.freeze({
      attach: (item) => requestCall("composer-attach", { item }),
      targets: () => requestCall("composer-targets", {}),
    }),
    events: Object.freeze({ subscribe: (topic, filter, listener) => subscribeUpdate("event", { topic, filter }, listener) }),
    poll: Object.freeze({ subscribe: (options, listener) => subscribeUpdate("poll", { options }, listener) }),
    state: Object.freeze({
      read: () => globalThis.cakeArtifact.read(),
      replace: (value, version) => globalThis.cakeArtifact.replace(value, version),
      update: (edits, version, initialValue) => globalThis.cakeArtifact.update(edits, version, initialValue),
      subscribe: (listener) => globalThis.cakeArtifact.subscribe(() => listener(globalThis.cakeArtifact.getSnapshot())),
    }),
  });
`;

export const widgetSdkHooks = [
  "export function useCake() { return globalThis.cake; }",
  "export function useCurrentSession() { const context = useSyncExternalStore(bridge.subscribeContext, bridge.getContext, bridge.getContext); return context?.session ?? null; }",
  "export function useView() { return useSyncExternalStore(bridge.subscribeContext, bridge.getView, bridge.getView); }",
  "const rethrow = (error) => queueMicrotask(() => { throw error; });",
  "export function useActions(actions) { const latest = useRef(actions); latest.current = actions; const key = JSON.stringify(actions); useEffect(() => { globalThis.cake.actions.set(latest.current.map((action) => ({ ...action, onSelect: () => latest.current.find((item) => item.id === action.id)?.onSelect?.() }))).catch(rethrow); }, [key]); useEffect(() => () => { globalThis.cake.actions.set([]).catch(() => {}); }, []); }",
  "export function useViewTools(tools) { const latest = useRef(tools); latest.current = tools; const key = JSON.stringify(tools); useEffect(() => { globalThis.cake.view.setTools(latest.current.map((tool) => ({ ...tool, handler: (input) => latest.current.find((item) => item.name === tool.name)?.handler(input) }))).catch(rethrow); }, [key]); useEffect(() => () => { globalThis.cake.view.setTools([]).catch(() => {}); }, []); }",
  "export function useDictation() { const { getSnapshot, subscribe, ...controls } = globalThis.cake.dictation; const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot); return { ...snapshot, ...controls }; }",
  "export function useVoiceMode(onTurn, onClear) { const { getSnapshot, subscribe, start, ...controls } = globalThis.cake.voiceMode; const latest = useRef({ onTurn, onClear }); latest.current = { onTurn, onClear }; const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot); return { ...snapshot, ...controls, start: () => start({ onTurn: (turn) => latest.current.onTurn(turn), onClear: (cleared) => latest.current.onClear?.(cleared) }) }; }",
  "function useSubscription(subscribe, listener, dependencies) { const latest = useRef(listener); latest.current = listener; useEffect(() => { let disposed = false; let stop; subscribe((value) => { if (!disposed) latest.current(value); }).then((unsubscribe) => { if (disposed) unsubscribe(); else stop = unsubscribe; }).catch((error) => { if (!disposed) queueMicrotask(() => { throw error; }); }); return () => { disposed = true; stop?.(); }; }, dependencies); }",
  "export function useCakeEvent(topic, filter, listener) { const key = JSON.stringify(filter); useSubscription((receive) => filter === null ? Promise.resolve(() => {}) : globalThis.cake.events.subscribe(topic, filter, receive), listener, [topic, key]); }",
  "export function usePolling(options, listener) { const key = JSON.stringify(options); useSubscription((receive) => options === null ? Promise.resolve(() => {}) : globalThis.cake.poll.subscribe(options, receive), listener, [key]); }",
];
