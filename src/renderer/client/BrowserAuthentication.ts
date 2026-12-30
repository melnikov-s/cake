/** One non-overlapping poller per disconnected interval. */
export function pollBrowserAuthentication(
  immediate: boolean,
  delay: number,
  expired: () => void,
  request: typeof fetch = fetch,
) {
  const owner = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = async () => {
    await checkBrowserAuthentication(owner.signal, expired, request);
    if (!owner.signal.aborted) timer = setTimeout(check, delay);
  };
  if (immediate) void check();
  else timer = setTimeout(check, delay);
  return () => {
    owner.abort();
    clearTimeout(timer);
  };
}

/** A lost connection alone cannot tell an unreachable Cake from an expired sign-in. */
export async function checkBrowserAuthentication(
  signal: AbortSignal,
  expired: () => void,
  request: typeof fetch = fetch,
) {
  try {
    const response = await request("/auth/session", {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal,
    });
    if (!signal.aborted && response.status === 401) expired();
  } catch {
    // An unreachable host says nothing about the sign-in.
  }
}
