import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  openProjectTopicIndex,
  type TopicOriginal,
} from "../../../../src/services/pi-durable/project-topic-index";

const original = (
  sessionId: string,
  entryId: string,
  text: string,
  position = Number(entryId) || 1,
): TopicOriginal => ({
  sessionId,
  entryId,
  text,
  role: "assistant",
  timestamp: "2026-01-01T00:00:00Z",
  position,
});

it("persists shared and noncontiguous original links, BM25 ranks real passages, and excludes denied sessions before selecting", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cake-topic-fts-"));
  const path = join(dir, "project-topics.sqlite");
  try {
    const first = openProjectTopicIndex(path, "chat");
    try {
      first.sync(
        ["topic-3", "topic-40"],
        [
          {
            topicId: "topic-3",
            original: original("chat", "3", "We are discussing the Borealis rollback plan."),
          },
          {
            topicId: "topic-40",
            original: original("chat", "40", "Unrelated discussion of the Polaris newsletter"),
          },
          {
            topicId: "topic-3",
            original: original(
              "chat",
              "91",
              "Returning to Borealis: rollback grace window is 17 minutes.",
            ),
          },
          {
            topicId: "topic-3",
            original: original(
              "worker",
              "d1",
              `${"Earlier unremarkable context. ".repeat(43)}The Borealis health endpoint uses port 4419.`,
            ),
          },
          {
            topicId: "topic-3",
            original: original(
              "protected",
              "q1",
              "Borealis health endpoint port private-violet forbidden.",
            ),
          },
        ],
        102,
      );
      first.link(
        "topic-40",
        original("worker", "d1", "Already indexed, don't duplicate or replace the original"),
      );
      first.link("topic-3", original("chat", "11", "An early reply indexed after later inputs."));
      first.link("topic-3", original("worker", "z0", "An earlier native entry, linked second.", 0));
    } finally {
      first.close();
    }
    const reopened = openProjectTopicIndex(path, "chat");
    const allowed = ["chat", "worker"];
    try {
      expect(reopened.through()).toBe(102);
      expect(reopened.topicSessions("topic-3", allowed, "", 10)).toEqual(["chat", "worker"]);
      const firstPage = reopened.history("topic-3", allowed, "chat", 0, 2);
      expect(firstPage.map((row) => row.entryId)).toEqual(["3", "11"]);
      expect(
        reopened
          .history("topic-3", allowed, "chat", firstPage[1]!.id, 10)
          .map((row) => row.entryId),
      ).toEqual(["91"]);
      expect(
        reopened.history("topic-3", allowed, "worker", 0, 10).map((row) => row.entryId),
      ).toEqual(["z0", "d1"]);
      expect(
        reopened.search("What is the Borealis rollback grace window?", ["topic-3"], allowed, 1)[0]
          ?.entryId,
      ).toBe("91");
      const results = reopened.search('Borealis "health endpoint" port', null, allowed, 12);
      expect(results[0]).toMatchObject({
        ref: "cake://session/worker?message=d1",
        topicIds: ["topic-3", "topic-40"],
        offset: expect.any(Number),
      });
      expect(results[0]?.offset).toBeGreaterThan(0);
      expect(results.filter(({ entryId }) => entryId === "d1")).toHaveLength(1);
      expect(results.every(({ sessionId }) => sessionId !== "protected")).toBe(true);
      expect(reopened.search("private violet forbidden", null, allowed, 12)).toEqual([]);
      expect(reopened.search("different term OR (*) NEAR {", null, allowed, 12)).toEqual([]);
      expect(reopened.search("4419", ["topic-40"], ["chat"], 1)).toEqual([]);
    } finally {
      reopened.close();
    }
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare("SELECT body FROM topic_fts LIMIT 1").get()?.body).toBeNull();
    } finally {
      db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
