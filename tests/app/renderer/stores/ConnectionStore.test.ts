import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hostConnection } from "../../../helpers/hostConnection";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("says nothing about a short interruption, and one calm thing about a longer one", () => {
  const connection = hostConnection();
  connection.connectionChanged(false);
  expect(connection.status).toBe("reconnecting");
  vi.advanceTimersByTime(3_900);
  expect(connection.notice).toBeUndefined();
  vi.advanceTimersByTime(200);
  expect(connection.notice).toEqual({ message: "Reconnecting…" });
  vi.advanceTimersByTime(60_000);
  expect(connection.notice?.message).toMatch(/^Can't reach Cake/);
  connection.connectionChanged(true);
  expect(connection.notice).toBeUndefined();
  connection.connectionChanged(false);
  expect(connection.notice).toBeUndefined();
});

it("does not count the time a page spent in the background", () => {
  const connection = hostConnection();
  connection.connectionChanged(false);
  vi.advanceTimersByTime(30_000);
  connection.resumed();
  expect(connection.notice).toBeUndefined();
  vi.advanceTimersByTime(4_000);
  expect(connection.notice).toEqual({ message: "Reconnecting…" });
});

it("tells offline, signed out and a first connection apart", () => {
  const connection = hostConnection(false);
  vi.advanceTimersByTime(4_000);
  expect(connection.notice).toEqual({ message: "Connecting…" });
  connection.setOnline(false);
  expect(connection.status).toBe("offline");
  expect(connection.notice?.message).toMatch(/^You're offline/);
  connection.signInExpired();
  expect(connection.notice).toEqual({
    message: "You're signed out. Sign in to continue.",
    signIn: true,
  });
  connection.connectionChanged(true);
  expect(connection.status).toBe("connected");
});

it("settles waiters on the next connection, unless they stop waiting", async () => {
  const connection = hostConnection(false);
  const waiting = connection.whenConnected();
  const stopped = new AbortController();
  const given = connection.whenConnected(stopped.signal);
  stopped.abort(new Error("stopped"));
  await expect(given).rejects.toThrow("stopped");
  connection.connectionChanged(true);
  await expect(waiting).resolves.toBeUndefined();
});
