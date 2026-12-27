import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { Schema } from "effect";

export const forkBoundaryType = "cake.fork-boundary/v1";
const boundary = Schema.Struct({ sessionId: Schema.NonEmptyString });

/** Pi copies the branch, including older markers. Only the new file's own marker
 * ends the inherited prefix. A hidden custom entry never enters model context. */
export function appendForkBoundary(session: SessionManager) {
  session.appendCustomEntry(forkBoundaryType, { sessionId: session.getSessionId() });
}

export function decodeForkBoundary(data: unknown, sessionId: string) {
  return Schema.is(boundary)(data) && data.sessionId === sessionId;
}
