import { Schema } from "effect";

const Reading = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("top") }),
  Schema.Struct({ kind: Schema.Literal("bottom") }),
  Schema.Struct({
    kind: Schema.Literal("message"),
    messageId: Schema.String.check(Schema.isMaxLength(256)),
    offset: Schema.Finite,
  }),
]);

/** One visit to a place. IDs and positions only, never what a conversation says. */
export const Visit = Schema.Struct({
  address: Schema.String.check(Schema.isMaxLength(1024)),
  /** The address of the entry before it, when this app made that entry too. */
  from: Schema.optionalKey(Schema.String),
  /** The Project Chat to show if the session is gone. */
  home: Schema.optionalKey(Schema.String),
  /** The session was not resolved when it was last seen. */
  live: Schema.optionalKey(Schema.Boolean),
  reading: Schema.optionalKey(Reading),
});
export type Visit = typeof Visit.Type;
/** Reads the state of a history entry, which another version of the app may have written. */
export const decodeVisit = Schema.decodeUnknownOption(Visit);

const Remembered = Schema.Struct({ account: Schema.String, visit: Visit });
const decodeRemembered = Schema.decodeUnknownOption(Schema.fromJsonString(Remembered));
const key = "cake.browser.place.v1";

/**
 * Where this browser was last. The tab's own storage says it for a reload. The other one outlives
 * the tab: a Home Screen app always starts at "/" and may have lost everything else.
 */
export function placeMemory(account: string, tab: Storage, browser: Storage) {
  return {
    read(address?: string): Visit | undefined {
      for (const storage of [tab, browser]) {
        const saved = decodeRemembered(storage.getItem(key));
        if (saved._tag === "None" || saved.value.account !== account) continue;
        if (address === undefined || saved.value.visit.address === address)
          return saved.value.visit;
      }
      return undefined;
    },
    clear() {
      for (const storage of [tab, browser]) storage.removeItem(key);
    },
    write(visit: Visit) {
      const { from: _, ...place } = visit;
      const saved = JSON.stringify({ account, visit: place });
      for (const storage of [tab, browser])
        try {
          storage.setItem(key, saved);
        } catch {
          // Storage can be full or blocked. The address still names the place.
        }
    },
  };
}
export type PlaceMemory = ReturnType<typeof placeMemory>;
