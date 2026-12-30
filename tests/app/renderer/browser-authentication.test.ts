import { expect, it, vi } from "vitest";
import {
  pollBrowserAuthentication,
  checkBrowserAuthentication,
} from "../../../src/renderer/client/BrowserAuthentication";

it("does not overlap sign-in checks or expire a reconnected page", async () => {
  vi.useFakeTimers();
  try {
    const pending = Promise.withResolvers<Response>();
    const request = vi.fn<typeof fetch>(() => pending.promise);
    const expire = vi.fn();
    const stop = pollBrowserAuthentication(true, 5000, expire, request);
    await vi.advanceTimersByTimeAsync(15000);
    expect(request).toHaveBeenCalledOnce();
    stop();
    expect(request.mock.calls[0]![1]?.signal?.aborted).toBe(true);
    pending.resolve(new Response(null, { status: 401 }));
    await vi.advanceTimersByTimeAsync(10000);
    expect(expire).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("reports an expired sign-in only when the host confirms an expired or revoked session", async () => {
  const signal = new AbortController().signal;
  const signIn = vi.fn();
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 401 }));
  await checkBrowserAuthentication(signal, signIn, request);
  expect(request).toHaveBeenCalledWith("/auth/session", {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
  });
  expect(signIn).toHaveBeenCalledOnce();
});

it("keeps reconnecting on a network failure, valid sessions or disposal", async () => {
  const owner = new AbortController();
  const signIn = vi.fn();
  const request = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  await checkBrowserAuthentication(owner.signal, signIn, request);
  await checkBrowserAuthentication(owner.signal, signIn, request);
  owner.abort();
  await checkBrowserAuthentication(owner.signal, signIn, request);
  expect(signIn).not.toHaveBeenCalled();
});
