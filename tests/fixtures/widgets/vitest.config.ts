import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/fixtures/widgets/delta-pr-tracker-*.test.ts"],
    maxWorkers: 1,
  },
});
