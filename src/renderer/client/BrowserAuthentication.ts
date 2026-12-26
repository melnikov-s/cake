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
