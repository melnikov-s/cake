const KEY = "cake:voice-mode-hold";

/**
 * A page that reloads cannot tell Cake any more that its voice mode is over, so the next page of the
 * same tab does. Private browsing can refuse the storage; then the lease ends it.
 */
export function rememberVoiceHold(id: string): void {
  try {
    sessionStorage.setItem(KEY, id);
  } catch {
    // See above.
  }
}

export function forgetVoiceHold(id: string): void {
  try {
    if (sessionStorage.getItem(KEY) === id) sessionStorage.removeItem(KEY);
  } catch {
    // See above.
  }
}

/** Only after a reload: a duplicated tab gets a copy of the storage while the first one goes on. */
export function voiceHoldBeforeReload(): string | undefined {
  const [navigation] = performance.getEntriesByType("navigation");
  if (!navigation || !("type" in navigation) || navigation.type !== "reload") return undefined;
  try {
    return sessionStorage.getItem(KEY) ?? undefined;
  } catch {
    return undefined;
  }
}
