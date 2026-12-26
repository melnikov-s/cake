import { Context, Effect, Layer } from "effect";
import {
  ClientConnections,
  ClientConnectionsLive,
} from "../../src/services/clients/ClientConnections";

/** Production connections, of which 1 to 99 are open desktop windows. */
export const ConnectedClientsLive = Layer.effect(
  ClientConnections,
  Effect.gen(function* () {
    const clients = Context.get(yield* Layer.build(ClientConnectionsLive), ClientConnections);
    for (let id = 1; id <= 99; id += 1) clients.desktop(id);
    return clients;
  }),
);
