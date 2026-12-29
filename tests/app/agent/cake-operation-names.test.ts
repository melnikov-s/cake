import { expect, it } from "vitest";
import {
  cakeOperationNames,
  isCakeOperationReference,
} from "../../../src/contracts/agent/cake-operation-names";
import { everyCommand } from "../helpers/everyCommand";

it("names every Cake command, and nothing else", () => {
  expect([...cakeOperationNames].sort()).toEqual(
    [...new Set(everyCommand().map(({ command }) => command))].sort(),
  );
});

it("tells commands and their help from files", () => {
  for (const command of [
    "artifacts.capture",
    "memory.recall",
    "sessions.send.help",
    "artifacts.list.output-schema",
    "todos.help",
  ])
    expect(isCakeOperationReference(command)).toBe(true);
  for (const file of ["app.tsx", "sessions.md", "settings.json", "notes.help", "todos.md.help"])
    expect(isCakeOperationReference(file)).toBe(false);
});
