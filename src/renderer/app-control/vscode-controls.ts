import { Schema } from "effect";
import { EditorSelectionId } from "../../contracts/editor/editor-selection";
import {
  VscodeOpenInput,
  VscodeSelectionsInput,
  navigationEditorLocation,
  selectionEditorLocation,
} from "../../contracts/editor/vscode-tool-input";
import type { AppControlResult } from "./app-control-data";
import { defineControl } from "./control-definition";
export const vscodeControls = [
  ...(["vscode.selections.add", "vscode.selections.set"] as const).map((command) =>
    defineControl({
      command,
      args: VscodeSelectionsInput,
      scope: "internal",
      run: async (input, { host, source }, operation): Promise<AppControlResult> => {
        if (!source?.workingDirectory)
          return {
            ok: false,
            command: operation,
            error: "Embedded VS Code requires a Project Chat or Project Session Working Directory.",
          };
        const update = await host.vscode.writeSelections(
          source,
          input.selections.map(selectionEditorLocation),
          operation === "vscode.selections.set",
        );
        return { ok: true, command: operation, update };
      },
    }),
  ),
  defineControl({
    command: "vscode.selections.list",
    args: Schema.Struct({}),
    scope: "internal",
    run: async (_input, { host, source }, command): Promise<AppControlResult> => {
      if (!source?.workingDirectory)
        return {
          ok: false,
          command,
          error: "Embedded VS Code requires a Project Chat or Project Session Working Directory.",
        };
      return {
        ok: true,
        command,
        state: host.vscode.listSelections(source),
      };
    },
  }),
  defineControl({
    command: "vscode.selections.remove",
    args: Schema.Struct({ id: EditorSelectionId }),
    scope: "internal",
    run: async (input, { host, source }, command): Promise<AppControlResult> => {
      if (!source?.workingDirectory)
        return {
          ok: false,
          command,
          error: "Embedded VS Code requires a Project Chat or Project Session Working Directory.",
        };
      return {
        ok: true,
        command,
        update: await host.vscode.removeSelection(source, input.id),
      };
    },
  }),
  defineControl({
    command: "vscode.selections.clear",
    args: Schema.Struct({}),
    scope: "internal",
    run: async (_input, { host, source }, command): Promise<AppControlResult> => {
      if (!source?.workingDirectory)
        return {
          ok: false,
          command,
          error: "Embedded VS Code requires a Project Chat or Project Session Working Directory.",
        };
      return {
        ok: true,
        command,
        update: await host.vscode.clearSelections(source),
      };
    },
  }),
  defineControl({
    command: "vscode.enter",
    args: Schema.Struct({}),
    scope: "internal",
    run: async (_input, { host, source }, command): Promise<AppControlResult> => {
      if (!source?.workingDirectory)
        return {
          ok: false,
          command,
          error: "Embedded VS Code requires a Project Chat or Project Session Working Directory.",
        };
      await host.vscode.enter(source);
      return { ok: true, command, entered: true };
    },
  }),
  defineControl({
    command: "vscode.open",
    args: VscodeOpenInput,
    scope: "internal",
    run: async (input, { host, source }, command): Promise<AppControlResult> => {
      if (!source?.workingDirectory)
        return {
          ok: false,
          command,
          error: "Embedded VS Code requires a Project Chat or Project Session Working Directory.",
        };
      const location = navigationEditorLocation(input);
      const reveal = await host.vscode.open(source, location);
      return { ok: true, command, opened: location, reveal };
    },
  }),
];
