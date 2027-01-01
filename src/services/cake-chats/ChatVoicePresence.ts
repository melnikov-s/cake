import { Clock, Context, Effect, Layer, Scope, Stream, SubscriptionRef } from "effect";
import {
  VOICE_LEASE_MS,
  type VoiceDevice,
  type VoiceModeCurrent,
  type VoiceModeHold,
  type VoiceModeOver,
  type VoiceModeReport,
} from "../../contracts/speech/voice-mode-data";
import { makeChangeSignal } from "../change-feeds/ChangeSignal";

/** Enough for every device that could still come back. */
const REMEMBERED_ENDS = 100;

/** Whether the user talks with a chat in voice mode. */
export interface ChatVoice {
  /** When voice mode was turned on. Absent while it is off. */
  readonly since?: number;
  /** Since when nobody talks and no answer is due. Absent while the user has the floor. */
  readonly quietSince?: number;
  /** When it was last turned off. Unknown after a restart. */
  readonly endedAt?: number;
}

/**
 * The one voice mode that is on in this Cake: its chat, its device and whether the user talks. It is
 * only in memory. After a restart it is off until its device holds on again.
 */
export class ChatVoicePresence extends Context.Service<
  ChatVoicePresence,
  {
    /**
     * Turns voice mode on, and ends it wherever else it was. Tells once why this one is over. A
     * device that was away and holds on again learns that, instead of taking it back.
     */
    readonly hold: (input: VoiceModeHold) => Stream.Stream<VoiceModeOver>;
    /** The sign of life of the device that has it. Without one, voice mode ends. */
    readonly report: (id: string, report: VoiceModeReport["report"]) => Effect.Effect<void>;
    /** Ends it from another device. Nothing waits for the device that has it. */
    readonly end: (id: string, by: VoiceDevice) => Effect.Effect<void>;
    readonly observe: () => Stream.Stream<VoiceModeCurrent>;
    readonly state: (sessionId: string) => Effect.Effect<ChatVoice>;
    /** Emits at once and when something in `state` changes. */
    readonly changes: () => Stream.Stream<void>;
  }
>()("cake/services/cake-chats/ChatVoicePresence") {
  static readonly layer = Layer.effect(
    ChatVoicePresence,
    Effect.gen(function* () {
      const scope = yield* Scope.Scope;
      const signal = yield* makeChangeSignal();
      const current = yield* SubscriptionRef.make<VoiceModeCurrent>({});
      let talk: { since: number; quietSince?: number; reportedAt: number } | undefined;
      const endedAt = new Map<string, number>();
      /** Why each voice mode is over. Undefined if its own device ended it. */
      const over = new Map<string, VoiceModeOver | undefined>();

      const remember = (id: string, why: VoiceModeOver | undefined) => {
        over.set(id, why);
        for (const old of over.keys()) {
          if (over.size <= REMEMBERED_ENDS) break;
          over.delete(old);
        }
      };
      const finish = Effect.fnUntraced(function* (
        id: string,
        why: VoiceModeOver | undefined,
        at?: number,
      ) {
        const { hold } = yield* SubscriptionRef.get(current);
        if (hold?.id !== id) return;
        remember(id, why);
        endedAt.set(hold.sessionId, at ?? (yield* Clock.currentTimeMillis));
        talk = undefined;
        yield* SubscriptionRef.set(current, {});
        signal.notify();
      });
      /** Ends it if its device said nothing for too long. Otherwise says how long it still has. */
      const remaining = Effect.fnUntraced(function* () {
        const { hold } = yield* SubscriptionRef.get(current);
        if (!hold || !talk) return 0;
        const until = talk.reportedAt + VOICE_LEASE_MS;
        const left = until - (yield* Clock.currentTimeMillis);
        if (left <= 0) yield* finish(hold.id, { reason: "lost" }, until);
        return left;
      });
      const watch = Effect.fnUntraced(function* (id: string) {
        for (;;) {
          const left = yield* remaining();
          if ((yield* SubscriptionRef.get(current)).hold?.id !== id) return;
          yield* Effect.sleep(left);
        }
      });
      const claim = Effect.fnUntraced(function* (input: VoiceModeHold) {
        yield* remaining();
        if (over.has(input.id)) return;
        const now = yield* Clock.currentTimeMillis;
        const { hold: before } = yield* SubscriptionRef.get(current);
        if (before?.id === input.id) {
          if (talk) talk.reportedAt = now;
          return;
        }
        // It goes on in a chat that only changes the device.
        const since = (before?.sessionId === input.sessionId ? talk?.since : undefined) ?? now;
        if (before) {
          remember(before.id, { reason: "started", by: input.device });
          endedAt.set(before.sessionId, now);
        }
        talk = { since, reportedAt: now };
        yield* SubscriptionRef.set(current, { hold: input });
        signal.notify();
        yield* Effect.forkIn(watch(input.id), scope);
      });

      return ChatVoicePresence.of({
        hold: (input) =>
          Stream.unwrap(
            Effect.gen(function* () {
              yield* claim(input);
              return SubscriptionRef.changes(current).pipe(
                Stream.filter(({ hold }) => hold?.id !== input.id),
                Stream.take(1),
                Stream.flatMap(() => {
                  const why = over.get(input.id);
                  return why ? Stream.succeed(why) : Stream.empty;
                }),
              );
            }),
          ),
        report: Effect.fn("ChatVoicePresence.report")(function* (id, report) {
          yield* remaining();
          const { hold } = yield* SubscriptionRef.get(current);
          if (report === "off") {
            // It can overtake the hold that it ends.
            if (hold?.id !== id && !over.has(id)) remember(id, undefined);
            return yield* finish(id, undefined);
          }
          if (hold?.id !== id || !talk) return;
          const now = yield* Clock.currentTimeMillis;
          const wasQuiet = talk.quietSince !== undefined;
          talk = {
            since: talk.since,
            reportedAt: now,
            ...(report === "quiet" ? { quietSince: talk.quietSince ?? now } : null),
          };
          if (wasQuiet !== (report === "quiet")) signal.notify();
        }),
        end: Effect.fn("ChatVoicePresence.end")((id, by) => finish(id, { reason: "ended", by })),
        observe: () => SubscriptionRef.changes(current),
        state: Effect.fn("ChatVoicePresence.state")(function* (sessionId) {
          yield* remaining();
          const { hold } = yield* SubscriptionRef.get(current);
          if (talk && hold?.sessionId === sessionId)
            return {
              since: talk.since,
              ...(talk.quietSince === undefined ? null : { quietSince: talk.quietSince }),
            };
          const ended = endedAt.get(sessionId);
          return ended === undefined ? {} : { endedAt: ended };
        }),
        changes: signal.changes,
      });
    }),
  );
}
