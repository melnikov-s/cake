import { expect, it, vi } from "vitest";
import { checkBrowserAuthentication } from "../../../src/renderer/client/BrowserAuthentication";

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
