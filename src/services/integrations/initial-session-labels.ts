import type { UtilityModel } from "../../contracts/conversations/session-contract";
import type { CakeSessionRuntimeOptions } from "../pi/runtime/cake-session-runtime";

/** One per retained runtime. Claim the first request before starting utility work: even an
 * empty result, a manual assignment or a failed selection must not relabel a later turn. */
export function makeInitialSessionLabeler(
  runtime: Pick<CakeSessionRuntimeOptions, "auxiliary" | "autoLabelSession" | "utilityModel">,
  newSession: boolean,
) {
  let pending = newSession && !runtime.auxiliary ? runtime.autoLabelSession : undefined;
  return (text: string, model?: UtilityModel) => {
    if (!pending) return;
    const firstUserMessage = text.trim();
    if (!firstUserMessage) return;
    const select = pending;
    pending = undefined;
    const utilityModel = model ?? runtime.utilityModel?.();
    if (utilityModel)
      return (signal: AbortSignal) => select({ utilityModel, firstUserMessage, signal });
  };
}
