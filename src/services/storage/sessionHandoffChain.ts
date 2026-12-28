import { Effect, Option } from "effect";
import { SessionBindingStorage, type SessionBinding } from "./SessionBindingStorage";

/** Each successor commits exactly one edge. Never infer continuity from title, path or provider. */
export function indexHandoffs(rows: readonly SessionBinding[]) {
  const next = new Map<string, SessionBinding>();
  const successors = new Set<string>();
  for (const row of rows)
    if (row.handoffFrom) {
      next.set(row.handoffFrom, row);
      successors.add(row.sessionId);
    }
  const index = new Map<
    string,
    {
      currentSessionId: string;
      currentIntegration: string;
      index: number;
      count: number;
      sessionIds: readonly string[];
    }
  >();
  for (const [first, row] of next) {
    if (successors.has(first)) continue;
    const sessionIds = [first];
    let current: SessionBinding | undefined = row;
    while (current) {
      sessionIds.push(current.sessionId);
      const following = next.get(current.sessionId);
      if (!following) {
        const owner = {
          currentSessionId: current.sessionId,
          currentIntegration: current.integration,
          count: sessionIds.length,
          sessionIds,
        };
        sessionIds.forEach((id, i) => index.set(id, { ...owner, index: i + 1 }));
      }
      current = following;
    }
  }
  return index;
}

export const handoffChain = Effect.fn("SessionBindings.handoffChain")(function* (
  sessionId: string,
) {
  const storage = yield* SessionBindingStorage;
  const chain = indexHandoffs(yield* storage.list()).get(sessionId);
  return {
    currentSessionId: chain?.currentSessionId ?? sessionId,
    sessionIds: chain?.sessionIds ?? [sessionId],
  };
});

/** Catalog-only runtimes (including legacy Pi) can run without integration bindings. */
export const catalogHandoffs = Effect.fn("SessionBindings.catalogHandoffs")(function* () {
  const storage = yield* Effect.serviceOption(SessionBindingStorage);
  return indexHandoffs(Option.isSome(storage) ? yield* storage.value.list() : []);
});
