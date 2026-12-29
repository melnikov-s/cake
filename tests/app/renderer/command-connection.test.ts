import { afterEach, expect, it, vi } from "vitest";
import {
  ConnectionLostError,
  overConnection,
} from "../../../src/renderer/client/command-connection";
import { hostConnection } from "../../helpers/hostConnection";

afterEach(() => void vi.restoreAllMocks());

it("asks again for information after a lost connection", async () => {
  const connection = hostConnection();
  const attempt = vi
    .fn(async () => "answer")
    .mockRejectedValueOnce(new ConnectionLostError("application.getState", "lost"));
  await expect(
    overConnection(connection, "application.getState", attempt, undefined),
  ).resolves.toBe("answer");
  expect(attempt).toHaveBeenCalledTimes(2);
});

it("holds a request for information until the first connection, however long that takes", async () => {
  const connection = hostConnection(false);
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const attempt = vi.fn(async () => "answer");
  const reads = ["artifacts.catalog", "artifacts.effective"].map((operation) =>
    overConnection(connection, operation, attempt, undefined),
  );
  await Promise.resolve();
  expect(attempt).not.toHaveBeenCalled();
  connection.connectionChanged(true);
  await expect(Promise.all(reads)).resolves.toEqual(["answer", "answer"]);
  expect(timeout).not.toHaveBeenCalled();
});

it("never repeats an action whose answer was lost, and says so where it was asked for", async () => {
  const attempt = vi.fn(async () => {
    throw new ConnectionLostError("artifacts.delete", "lost");
  });
  await expect(
    overConnection(hostConnection(), "artifacts.delete", attempt, undefined),
  ).rejects.toThrow("may or may not have happened");
  expect(attempt).toHaveBeenCalledTimes(1);
});

it("runs an action after a quick reconnect, but not long after it was asked for", async () => {
  const connection = hostConnection(false);
  const attempt = vi.fn(async () => "done");
  const quick = overConnection(connection, "artifacts.delete", attempt, undefined);
  connection.connectionChanged(true);
  await expect(quick).resolves.toBe("done");

  connection.connectionChanged(false);
  const limit = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
  const late = overConnection(connection, "artifacts.delete", attempt, undefined);
  limit.abort();
  await expect(late).rejects.toThrow("Cake is not connected, so nothing was changed.");
  connection.connectionChanged(true);
  expect(attempt).toHaveBeenCalledTimes(1);
});
