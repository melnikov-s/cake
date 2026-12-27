import { Schema } from "effect";

/** Tempo range, relative to the voice's normal speed. */
export const SpeechOutputSpeed = Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: 2 }));
