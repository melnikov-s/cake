import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";
import {
  ClientConnections,
  ClientConnectionsLive,
} from "../../../../src/services/clients/ClientConnections";

it.effect("sends the window commands of an artifact window to a window that has navigation", () =>
  Effect.gen(function* () {
    const clients = yield* ClientConnections;
    const browser = clients.socket();
    const main = clients.desktop(10);
    const artifact = clients.desktop(20, main);
    // Opened by a link inside an artifact window.
    const linked = clients.desktop(30, artifact);
    expect(clients.commandWindow(browser)).toBe(browser);
    expect(clients.commandWindow(main)).toBe(main);
    expect(clients.commandWindow(artifact)).toBe(main);
    expect(clients.commandWindow(linked)).toBe(main);

    clients.release(main);
    expect(clients.commandWindow(artifact)).toBe(artifact);
    const reopened = clients.desktop(40);
    expect(clients.commandWindow(artifact)).toBe(reopened);
    clients.release(artifact);
    expect(clients.commandWindow(linked)).toBe(reopened);
  }).pipe(Effect.provide(ClientConnectionsLive)),
);
