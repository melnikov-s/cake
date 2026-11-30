import { Schema } from "effect";
import { ResultDelivery } from "./result-delivery";
import { inputRefsSchema } from "./task-input";

/** Outbound intent, independent of the completion's return resultDelivery. */
export const SessionMessageDelivery = Schema.Literals(["fyi", "prompt", "steer", "queue"]);
export type SessionMessageDelivery = typeof SessionMessageDelivery.Type;

/** Context-independent incompatibilities, checked before routing or forwarding inputs. */
export const sessionMessageDeliveryCheck = Schema.makeFilter(
  (input: {
    readonly delivery?: SessionMessageDelivery;
    readonly resultDelivery?: ResultDelivery;
    readonly inputRefs?: readonly string[];
  }) => input.delivery !== "fyi" || (input.resultDelivery !== "reply" && !input.inputRefs?.length),
  { message: "A passive FYI cannot request continuation or forward attachments" },
);

export const SessionMessageDeliveryOptions = Schema.Struct({
  delivery: Schema.optionalKey(SessionMessageDelivery),
  resultDelivery: Schema.optionalKey(ResultDelivery),
  inputRefs: Schema.optionalKey(inputRefsSchema),
}).check(sessionMessageDeliveryCheck);

export const sessionMessageDeliveryGuidance =
  "delivery: fyi is context only. It never wakes the recipient and is read only with their next human message. Never request action or a response via FYI. Use prompt for an immediate question or assignment, queue for ordered future work, steer for corrections; omission steers active work or starts idle work. Use resultDelivery: reply when a response is owed. Receipts prove retention/admission, not visibility/execution. No acknowledgment-only replies.";

export function immediateDelivery(
  streaming: boolean | undefined,
  delivery?: SessionMessageDelivery,
) {
  return delivery ?? (streaming ? "steer" : "prompt");
}
