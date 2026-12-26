/**
 * Something the user did, and what Cake did because of it. The trace ID goes with every request
 * the action starts, so the backend's operations and the window's errors can be found together.
 */
export interface UserAction {
  readonly trace: string;
  /** `click new-session-button`: never a key, a label or a text. */
  readonly label?: string;
  readonly started: string[];
}

const MAX_STARTED = 8;
/** The browser announces an unhandled rejection a moment after the code that caused it. */
const ANNOUNCED_WITHIN_MS = 100;
let current: UserAction | undefined;
let last: { readonly action: UserAction; readonly endedAt: number } | undefined;

// Browsers on plain HTTP have no crypto.randomUUID.
const hex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

export const newSpanId = () => hex(8);

/** Event handlers, and what follows a response, run before the next timer. */
function during(action: UserAction) {
  current = action;
  setTimeout(() => {
    if (current !== action) return;
    current = undefined;
    last = { action, endedAt: performance.now() };
  }, 0);
}

export const currentAction = () => current;

/** For an error that nobody handled: the action that is running or has only just ended. */
export const causingAction = () =>
  current ??
  (last && performance.now() - last.endedAt < ANNOUNCED_WITHIN_MS ? last.action : undefined);

/** The action a request belongs to. One that Cake starts by itself gets a trace of its own. */
export function startRequest(operation: string): UserAction {
  const action = current ?? { trace: hex(16), started: [] };
  if (action.started.length < MAX_STARTED) action.started.push(operation);
  return action;
}

/** Code that waited for a request goes on as part of the same action. */
export const resumeAction = (action: UserAction) => {
  if (action.label) during(action);
};

const controls = "button,a,input,textarea,select,[role],[contenteditable]";

/** Cake's own names for the control. Its label and content can be the user's. */
function controlName(target: EventTarget | null) {
  if (!(target instanceof Element)) return undefined;
  const control = target.closest(controls) ?? target;
  return [
    control.getAttribute("data-testid"),
    control.getAttribute("data-slot"),
    control.getAttribute("role"),
    control.tagName.toLowerCase(),
  ].find((name) => name && /^[a-z][a-z-]{0,59}$/i.test(name));
}

/** Starts a new action with each click, key press and form submission. */
export function observeUserActions(target: Window): () => void {
  const kinds = [
    ["pointerdown", "click"],
    ["click", "click"],
    ["keydown", "key"],
    ["submit", "submit"],
  ] as const;
  const listeners = kinds.map(([type, kind]) => {
    const listener = (event: Event) => {
      const name = controlName(event.target);
      during({ trace: hex(16), label: name ? `${kind} ${name}` : kind, started: [] });
    };
    target.addEventListener(type, listener, { capture: true, passive: true });
    return () => target.removeEventListener(type, listener, { capture: true });
  });
  return () => {
    for (const stop of listeners) stop();
  };
}
