import type { ReadonlySignal } from "r-state-tree";

/** Store-local memoization. Only the signal's value is reactive; adding a key
 * must never change observable state or invalidate another derivation. */
export function signalCache<Value>() {
  const signals = new Map<string, ReadonlySignal<Value>>();
  return (key: string, create: () => ReadonlySignal<Value>): Value => {
    let signal = signals.get(key);
    if (!signal) {
      signal = create();
      signals.set(key, signal);
    }
    return signal.value;
  };
}
