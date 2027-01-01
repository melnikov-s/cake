import { Clock, Context, Effect, Layer, type Stream } from "effect";
import { makeChangeSignal } from "../change-feeds/ChangeSignal";

/** A window that closes or sleeps says nothing, so its last report counts only this long. */
export const CHAT_VOICE_REPORT_MS = 45_000;

/** Whether the user talks with a chat in voice mode. */
export interface ChatVoice {
  /** When voice mode was turned on. Absent while it is off. */
  readonly since?: number;
  /** Since when nobody talks and no answer is due. Absent while the user has the floor. */
  readonly quietSince?: number;
  /** When it was last turned off. Unknown after a restart. */
  readonly endedAt?: number;
}

export type ChatVoiceReport = "off" | "quiet" | "talking";

interface Conversation {
  readonly since: number;
  readonly quietSince?: number;
  readonly reportedAt: number;
}

/**
 * What the windows report about voice mode in a permanent chat. Process-local and advisory: after a
 * restart nothing is held until a window reports again.
 */
export class ChatVoicePresence extends Context.Service<
  ChatVoicePresence,
  {
    /** `voiceId` names one run of voice mode, so that one window cannot end another's. */
    readonly report: (
      sessionId: string,
      voiceId: string,
      report: ChatVoiceReport,
    ) => Effect.Effect<void>;
    readonly state: (sessionId: string) => Effect.Effect<ChatVoice>;
    /** Emits at once and when a window reports something new. */
    readonly changes: () => Stream.Stream<void>;
  }
>()("cake/services/cake-chats/ChatVoicePresence") {
  static readonly layer = Layer.effect(
    ChatVoicePresence,
    Effect.gen(function* () {
      const signal = yield* makeChangeSignal();
      const chats = new Map<string, Map<string, Conversation>>();
      const ended = new Map<string, number>();
      /** Those that still report. The others ended when their last report ran out. */
      const active = (sessionId: string, now: number) => {
        const conversations = chats.get(sessionId);
        for (const [id, { reportedAt }] of conversations ?? []) {
          const until = reportedAt + CHAT_VOICE_REPORT_MS;
          if (until > now) continue;
          conversations?.delete(id);
          ended.set(sessionId, Math.max(until, ended.get(sessionId) ?? 0));
        }
        return [...(conversations?.values() ?? [])];
      };
      return ChatVoicePresence.of({
        report: Effect.fn("ChatVoicePresence.report")(function* (sessionId, voiceId, report) {
          const now = yield* Clock.currentTimeMillis;
          active(sessionId, now);
          const conversations = chats.get(sessionId) ?? new Map<string, Conversation>();
          const before = conversations.get(voiceId);
          if (report === "off") {
            if (!conversations.delete(voiceId)) return;
            ended.set(sessionId, now);
            return signal.notify();
          }
          chats.set(
            sessionId,
            conversations.set(voiceId, {
              since: before?.since ?? now,
              reportedAt: now,
              ...(report === "quiet" ? { quietSince: before?.quietSince ?? now } : null),
            }),
          );
          if (!before || (before.quietSince === undefined) !== (report === "talking"))
            signal.notify();
        }),
        state: Effect.fn("ChatVoicePresence.state")(function* (sessionId) {
          const conversations = active(sessionId, yield* Clock.currentTimeMillis);
          const endedAt = ended.get(sessionId);
          if (!conversations.length) return endedAt === undefined ? {} : { endedAt };
          const quiet = conversations.flatMap(({ quietSince }) =>
            quietSince === undefined ? [] : [quietSince],
          );
          return {
            since: Math.min(...conversations.map(({ since }) => since)),
            ...(quiet.length === conversations.length ? { quietSince: Math.max(...quiet) } : null),
          };
        }),
        changes: signal.changes,
      });
    }),
  );
}
