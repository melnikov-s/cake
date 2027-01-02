import type { MessageWaitReason } from "../../contracts/diagnostics/message-report";

/** Adds up what a message waited for. It waits for one thing at a time. */
export function messageWaits(first: MessageWaitReason, now = () => performance.now()) {
  const totals = { preparing: 0, earlierMessage: 0, noConnection: 0, answer: 0 };
  let reason = first;
  let since = now();
  const add = () => {
    const at = now();
    totals[reason] += at - since;
    since = at;
  };
  return {
    waitFor(next: MessageWaitReason) {
      add();
      reason = next;
    },
    /** In whole milliseconds, up to now. */
    get totals() {
      add();
      return {
        preparing: Math.round(totals.preparing),
        earlierMessage: Math.round(totals.earlierMessage),
        noConnection: Math.round(totals.noConnection),
        answer: Math.round(totals.answer),
      };
    },
  };
}
