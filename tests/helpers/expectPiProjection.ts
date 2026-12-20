import { Schema } from "effect";
import { expect } from "vitest";
import {
  conversationSnapshotSchema,
  type ConversationSnapshot,
} from "../../src/contracts/conversations/session-contract";
import { projectSnapshot } from "../../src/services/integrations/projection";
import { piSnapshot } from "../../src/services/pi/integration-projection";

/** Compare the integrated projection with exactly what the renderer would
 * receive from the native snapshot, excluding capture-only watermarks. */
export function expectPiProjection(snapshot: ConversationSnapshot) {
  const { sessionId, workspacePath } = snapshot;
  const sdk = piSnapshot(snapshot);
  const projected = projectSnapshot(
    { sessionId, integrationId: "pi", nativeRef: sessionId },
    sdk,
    undefined,
    workspacePath,
  );
  expect(projected).toEqual(Schema.decodeUnknownSync(conversationSnapshotSchema)(snapshot));
}
