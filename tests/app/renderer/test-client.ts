import {
  changeAppearance,
  emptyAppearance,
  type Appearance,
  type AppearanceChange,
  type CakeAppearance,
} from "../../../src/contracts/application/appearance";
import type { Client } from "../../../src/renderer/client/Client";

/** Cake's appearance as the backend keeps it, without a file. It outlives one window's fixture. */
export function testCakeAppearance(appearance: Appearance = emptyAppearance) {
  let current: CakeAppearance = { revision: 0, appearance };
  return {
    current: () => current,
    application: {
      getAppearance: async () => current,
      changeAppearance: async (change: AppearanceChange) =>
        (current = {
          revision: current.revision + 1,
          appearance: changeAppearance(current.appearance, change),
        }),
    },
  };
}
export type TestCakeAppearance = ReturnType<typeof testCakeAppearance>;

/** Typed service-boundary overrides for renderer integration tests. */
export type TestClientOverrides = {
  readonly [Group in keyof Client]?: Partial<Client[Group]>;
};

/**
 * Creates a typed renderer Client whose unconfigured methods fail on use.
 *
 * Tests configure only external service boundaries they intentionally exercise. An unexpected
 * service call is therefore a useful failure rather than an undefined-method accident.
 */
export function createTestClient(overrides: TestClientOverrides = {}): Client {
  const groups = new Map<PropertyKey, object>();
  const target = Object.create(null) as Client;

  return new Proxy(target, {
    get(_target, group: string | symbol) {
      // These optional browser capabilities are absent, not RPC services, by default.
      if (group === "outbox" || group === "phoneDrafts" || group === "widgetDownloads")
        return overrides[group];
      const existing = groups.get(group);
      if (existing) return existing;

      const configured =
        typeof group === "string"
          ? (overrides[group as keyof TestClientOverrides] as object | undefined)
          : undefined;
      const service = new Proxy(configured ?? {}, {
        get(serviceTarget, operation: string | symbol, receiver) {
          if (Reflect.has(serviceTarget, operation))
            return Reflect.get(serviceTarget, operation, receiver);
          return () => {
            throw new Error(
              `Unexpected renderer Client call: ${String(group)}.${String(operation)}`,
            );
          };
        },
      });
      groups.set(group, service);
      return service;
    },
  });
}
