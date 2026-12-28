import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  fixtureCakeCall,
  fixtureDefaultPreset,
  fixtureTextReply,
} from "../electron/fixtures/fixture-model";
import { readStateDocument } from "../helpers/state-document";

export const pi = fixtureDefaultPreset({ name: "Local Pi" }).modelPresets[0];
export const scripted = {
  ...pi,
  id: "00000000-0000-4000-8000-0000000000f2",
  name: "Scripted fixture",
  integration: "scripted",
};

/** Runs on catalog-integration.ts. Its credential may reach that integration, but no message or
 * agent. */
export const fleet = {
  ...pi,
  id: "00000000-0000-4000-8000-0000000000f7",
  name: "Fleet review",
  integration: "harbor",
  modelId: "harbor-deep",
  options: { effort: "high", gatewayPhrase: "harbor-secret-preset" },
};

// Only the built-in integration talks to the local model server. Inspect the latest input,
// not the whole conversation, which contains prior requests and tool calls.
export function piReply(body: string) {
  const { messages } = JSON.parse(body);
  const last = messages.at(-1);
  const text = JSON.stringify(last.content);
  if (last.role === "tool") return fixtureTextReply("Requested scripted worker");
  if (text.includes("SCRIPTED_RESULT")) return fixtureTextReply("Pi received scripted result");
  if (text.includes("Delegate to scripted"))
    return fixtureCakeCall("spawn-scripted", {
      command: "sessions.create-child",
      input: {
        title: "Scripted worker",
        model: scripted.name,
        resultDelivery: "reply",
        assignment: { description: "Scripted worker", body: "SCRIPTED_WORKER" },
      },
    });
  if (text.includes("PI_WORKER"))
    return fixtureTextReply("PI_RESULT: completed the assigned Pi check.");
  return fixtureTextReply("Unexpected Pi turn");
}

export interface Call {
  operation: string;
  nativeRef?: string;
  turnId?: string;
  status?: string;
}
export async function seedColdMetadata(cakeHome: string, project: string) {
  // No native sessions exist for these rows. Even an attempted fetch is recorded by the plugin.
  await Promise.all(
    Array.from({ length: 128 }, async (_, index) => {
      const sessionId = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      const hash = createHash("sha256").update(sessionId).digest("hex");
      await writeFile(
        join(cakeHome, "state/session-bindings", `${hash}.json`),
        JSON.stringify({
          version: 1,
          data: {
            sessionId,
            integration: scripted.integration,
            nativeRef: `unopened:${index}`,
            workingDirectory: project,
            sessionDirectory: join(cakeHome, "pi/sessions"),
            name: `Unopened row ${index}`,
            createdAt: index + 1,
            messageCount: 2,
          },
        }),
      );
    }),
  );
}

// Recreate the crash window after the requester durably accepted its result but
// before Cake retired the outbox entry. Keep the actual family and child turn IDs.
export async function restoreObligation(journal: string, parentId: string, text: string) {
  const document = await readStateDocument(journal);
  const [family] = document.data.families;
  assert.equal(family.children.length, 1);
  const [{ sessionId }] = family.children;
  document.data.turns.push({
    sessionId,
    senderSessionId: parentId,
    turnId: sessionId,
    requestMessageId: sessionId,
    threadId: family.familyId,
    resultDelivery: "reply",
    reported: false,
    outcome: "complete",
    report: { outcome: "result", text },
  });
  await writeFile(journal, JSON.stringify(document));
}
