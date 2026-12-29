import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DOCUMENT_VERSION,
  JOURNAL_VERSION,
} from "../../src/services/storage/sessionFamilyDocumentCodec";

const sessionId = (index: number) => `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const words = "Checked the change, ran the focused tests and recorded what remains open. ";

/** A session-families document of about 9 MB: delivered reports, as a year of delegation leaves. */
export const largeFamilyDocument = (reports = 2_000, journal?: string) =>
  `${JSON.stringify(
    {
      ...(journal ? { version: JOURNAL_VERSION, journal } : { version: DOCUMENT_VERSION }),
      data: {
        families: [],
        spawnedSessions: [],
        turns: Array.from({ length: reports }, (_, index) => ({
          sessionId: sessionId(index),
          senderSessionId: sessionId(index + 1),
          turnId: `turn-${index}`,
          requestMessageId: `request-${index}`,
          threadId: `thread-${index}`,
          reported: true,
          outcome: "complete",
          report: { outcome: "completed", text: words.repeat(55).trim() },
        })),
      },
    },
    null,
    2,
  )}\n`;

/** Grows an existing window-state document with unsent drafts of sessions the user left open. */
export async function growWindowState(file: string, project: string, drafts = 800) {
  const document = JSON.parse(await readFile(file, "utf8"));
  const registry = document.data.children.sessionRegistry;
  for (let index = 0; index < drafts; index++) {
    const id = sessionId(index + 10_000);
    registry.state.targets.push({ sessionId: id, workspacePath: project });
    registry.children.sessions.push({
      key: id,
      state: {},
      children: {
        conversationSessionStore: {
          state: {},
          children: {
            composerStore: {
              state: {},
              children: {
                draftStore: {
                  state: { text: words.repeat(105), attachments: [], annotations: [] },
                  children: {},
                },
              },
            },
          },
        },
      },
    });
  }
  await writeFile(file, JSON.stringify(document));
}

/** As Cake leaves a document of this size: changes go to its journal. */
export async function writeLargeFamilies(cakeHome: string) {
  const state = join(cakeHome, "state");
  const journal = randomUUID();
  await writeFile(join(state, `session-families.${journal}.journal`), "");
  await writeFile(join(state, "session-families.json"), largeFamilyDocument(undefined, journal));
}
