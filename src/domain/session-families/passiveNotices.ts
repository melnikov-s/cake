import { Effect } from "effect";
import type { StoredPassiveNotice } from "../../contracts/conversations/passive-notice";
import type { CakeSessionHandle } from "../../services/integrations/CakeSessionRuntimes";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";

/**
 * Undelivered passive notices for one recipient. A notice whose earlier admission Pi already
 * recorded (including a canceled input) is settled instead of being carried again.
 */
export const takePassiveNotices = Effect.fn("PassiveNotices.take")(function* (
  handle: CakeSessionHandle,
  sessionId: string,
) {
  const storage = yield* SessionFamilyStorage;
  const passive: StoredPassiveNotice[] = [];
  const state = yield* storage.state();
  const legacyBoardBatches = new Set(state.boardDeliveries?.map((item) => item.turnId));
  for (const notice of state.passiveNotices ?? []) {
    if (notice.recipientSessionId !== sessionId || notice.delivered) continue;
    const turnId = notice.admissionTurnId;
    // Once the recovery input settles, Durable Pi's submission receipt still proves admission.
    const admitted =
      turnId &&
      ((handle.inputReceipt && (yield* handle.inputReceipt(turnId))) ||
        (handle.hasAdmittedInput && (yield* handle.hasAdmittedInput(turnId))));
    if (turnId && admitted) yield* storage.markPassiveNoticeAdmission([notice.id], turnId, true);
    else if (!legacyBoardBatches.has(notice.id)) passive.push(notice);
  }
  return passive;
});
