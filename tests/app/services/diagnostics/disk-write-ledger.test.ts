import { expect, it } from "vitest";
import { formatDiskBytes } from "../../../../src/contracts/application/disk-writes";
import {
  diskWriteLabel,
  makeDiskWriteLedger,
} from "../../../../src/services/diagnostics/disk-write-ledger";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const start = Date.parse("2026-12-20T08:00:00.000Z");

it("counts bytes and writes per file over the last hour and day", () => {
  let now = start;
  const ledger = makeDiskWriteLedger(() => now);
  ledger.record("/home/state/a.json", 100);
  ledger.record("/home/state/a.json", 50);
  now += 3 * HOUR;
  ledger.record("/home/state/b.json", 400);

  const { countedSince, lastHour, lastDay } = ledger.periods();
  expect(countedSince).toBe(start);
  expect(lastHour).toMatchObject({
    bytes: 400,
    files: [{ file: "state/b.json", bytes: 400, writes: 1 }],
  });
  expect(lastDay).toMatchObject({
    bytes: 550,
    systemBytes: null,
    files: [
      { file: "state/b.json", bytes: 400, writes: 1 },
      { file: "state/a.json", bytes: 150, writes: 2 },
    ],
  });

  now = start + 26 * HOUR;
  expect(ledger.periods().lastDay.bytes).toBe(400);
});

it("adds only the growth of the operating system's running total", () => {
  let now = start;
  const ledger = makeDiskWriteLedger(() => now);
  ledger.record("/home/state/a.json", 100);
  ledger.recordSystem(1_000);
  now += 2 * HOUR;
  ledger.recordSystem(1_250);
  const { lastHour, lastDay } = ledger.periods();
  expect(lastHour).toMatchObject({ bytes: 250, systemBytes: 250, countedBytes: 0 });
  // The larger count wins: the system sees databases, Cake sees writes not yet on disk.
  expect(lastDay).toMatchObject({ bytes: 1_250, systemBytes: 1_250, countedBytes: 100 });
});

it("keeps a day of history small, and adds a saved one to the current counts", () => {
  let now = start;
  const ledger = makeDiskWriteLedger(() => now);
  for (let step = 0; step < 24 * 6; step++) {
    for (let file = 0; file < 100; file++) ledger.record(`/home/state/file-${file}.json`, 10);
    now += 10 * MINUTE;
  }
  const saved = ledger.save();
  expect(saved.length).toBeLessThanOrEqual(6 + 25);
  expect(JSON.stringify(saved).length).toBeLessThan(40_000);

  const restarted = makeDiskWriteLedger(() => now);
  restarted.record("/home/state/file-0.json", 5);
  restarted.restore(saved);
  expect(restarted.periods().lastDay.countedBytes).toBe(ledger.periods().lastDay.countedBytes + 5);
});

it("labels files without session IDs or full paths", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  expect(diskWriteLabel("/Users/me/Library/Cake/window-state.json")).toBe("Cake/window-state.json");
  expect(diskWriteLabel(`/Users/me/.cake/state/recovery/${id}.json`)).toBe("state/recovery/*.json");
  expect(diskWriteLabel(`/Users/me/.cake/state/task-inputs/${id}/payload.json`)).toBe(
    "task-inputs/*/payload.json",
  );
  expect(diskWriteLabel(`/state/reviews/${"ab".repeat(32)}/${id}/${id}/${id}.json`)).toBe(
    "*/*/*/*.json",
  );
});

it("formats bytes in the decimal units macOS shows", () => {
  expect([0, 999, 1_000, 9_800_000, 999_999, 137_200_000_000].map(formatDiskBytes)).toEqual([
    "0 bytes",
    "999 bytes",
    "1 KB",
    "9.8 MB",
    "1 MB",
    "137 GB",
  ]);
});
