import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openTopicStorage } from "../../../src/services/tutor/topic-storage";

it("places only the active topic, gates mastery on distinct answers, and restores state from SQLite", () => {
  const root = mkdtempSync(join(tmpdir(), "cake-tutor-storage-"));
  const database = join(root, "learning.sqlite");
  let now = 1_000_000;
  let storage = openTopicStorage(database, () => now);
  try {
    const observed: Array<string | undefined> = [];
    const unsubscribe = storage.subscribe((state) => observed.push(state.active?.title));
    const algebra = storage.select({ _tag: "CreateTopic", title: " Linear Algebra " });
    if (algebra?.kind !== "topic") throw new Error("Topic was not activated");
    const placements = [{ title: "Independence", rationale: "Confuses span with basis", level: 2 }];
    const placed = storage.recordDiagnostic(algebra.id, placements, 0);
    expect(() => storage.recordDiagnostic(algebra.id, placements, 0)).toThrow("already recorded");
    const skill = placed.skills[0]!;
    const check = (entry: string, kind: "prompted" | "unprompted") =>
      storage.updateSkills(
        algebra.id,
        { updates: [{ skillId: skill.id, level: 4, check: kind }] },
        entry,
      ).skills[0]!.level;
    expect(check("10", "prompted")).toBe(2);
    expect(check("10", "unprompted")).toBe(2);
    expect(check("11", "unprompted")).toBe(3);
    expect(check("11", "unprompted")).toBe(3);
    storage.updateSkills(algebra.id, { difficulty: "harder" });
    const music = storage.select({ _tag: "CreateTopic", title: "Counterpoint" });
    if (music?.kind !== "topic") throw new Error("Topic was not activated");
    expect(music.skills).toEqual([]);
    expect(() => storage.updateSkills(algebra.id, {})).toThrow("not active");
    expect(() =>
      storage.updateSkills(music.id, {
        difficulty: "easier",
        updates: [{ skillId: skill.id, level: 2 }],
      }),
    ).toThrow("does not belong");
    expect(storage.getActive()?.difficulty).toBe(0);
    expect(observed[0]).toBeUndefined();
    expect(observed.at(-1)).toBe("Counterpoint");
    unsubscribe();

    storage.close();
    storage = openTopicStorage(database, () => now);
    expect(storage.getActive()?.id).toBe(music.id);
    const restored = storage.select({ _tag: "SelectItem", itemId: algebra.id });
    expect(restored).toMatchObject({
      diagnosticComplete: true,
      focusSkillId: skill.id,
      difficulty: 1,
      skills: [{ id: skill.id, level: 3, misconception: "Confuses span with basis" }],
    });
    if (restored?.kind !== "topic") throw new Error("Topic was not restored");
    now = restored.skills[0]!.reviewAt!;
    const review = storage.updateSkills(
      algebra.id,
      {
        updates: [{ skillId: skill.id, level: 1, check: "failed_review" }],
      },
      "12",
    );
    expect(review.skills[0]).toMatchObject({ level: 1, reviewAt: now });
  } finally {
    storage.close();
    rmSync(root, { force: true, recursive: true });
  }
});
