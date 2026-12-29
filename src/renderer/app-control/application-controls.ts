import { windowControlDefinitions } from "../../contracts/application/window-control-definitions";
import { Schema } from "effect";
import { formatArtifactRef } from "../../contracts/artifacts/artifact-lineage";
import { artifactWindowLineage } from "../../contracts/artifacts/artifact-window";
import { describeError } from "../lib/error-details";
import type { AppControlResult } from "./app-control-data";
import { getAppState } from "./control-projections";
import { trimmed } from "./control-arguments";
import { defineControl } from "./control-definition";
export const applicationControls = [
  defineControl({
    ...windowControlDefinitions["app.state"],
    run: async (_input, { host }, command): Promise<AppControlResult> => {
      return { ok: true, command, state: await getAppState(host) };
    },
  }),
  defineControl({
    ...windowControlDefinitions["app.user-selection"],
    run: async (_input, { host }, command): Promise<AppControlResult> => {
      return { ok: true, command, text: host.state.userSelection() };
    },
  }),
  defineControl({
    ...windowControlDefinitions["app.workspace"],
    run: async (input, { host }, command): Promise<AppControlResult> => {
      if (
        (input.visible !== undefined || input.mode !== undefined) &&
        !host.sessions.navigationEnabled()
      )
        return {
          ok: false,
          command,
          error: "Agent session navigation is disabled in Settings → Agent for this window.",
        };
      return { ok: true, command, workspace: host.presentation.workspace(input) };
    },
  }),
  defineControl({
    ...windowControlDefinitions["app.home"],
    run: async (_input, { host }, command): Promise<AppControlResult> => {
      if (!host.sessions.navigationEnabled())
        return {
          ok: false,
          command,
          error: "Agent session navigation is disabled in Settings → Agent for this window.",
        };
      return { ok: true, command, opened: await host.presentation.goUpOneLevel() };
    },
  }),
  // Changes no selection, so it needs no permission to navigate.
  defineControl({
    ...windowControlDefinitions["artifacts.open-window"],
    run: async (input, { host, source }, command): Promise<AppControlResult> => {
      try {
        const lineageId = artifactWindowLineage(input);
        const { alreadyOpen } = await host.presentation.openArtifactWindow(
          lineageId,
          source?.sessionId,
        );
        const reference = formatArtifactRef({ lineageId });
        return { ok: true, command, opened: { reference, alreadyOpen } };
      } catch (error) {
        return { ok: false, command, error: describeError(error).message };
      }
    },
  }),
  defineControl({
    ...windowControlDefinitions["notifications.send"],
    run: async (input, { host, source, recordNotice }, command): Promise<AppControlResult> => {
      const notice = {
        kind: "notification" as const,
        title: source ? `${input.title} · ${source.title}` : input.title,
        detail: input.body,
        tone: input.level,
      };
      if (source) Object.assign(notice, { sessionId: source.sessionId });
      if (source?.projectPath) Object.assign(notice, { projectPath: source.projectPath });
      const recording = recordNotice?.(notice);
      await host.presentation.showNotification({
        title: input.title,
        body: input.body,
        level: input.level,
        source,
      });
      await recording;
      return { ok: true, command, status: "queued" };
    },
  }),
  defineControl({
    command: "agent.action",
    args: Schema.Struct({
      action: Schema.Literals(["compact", "rename", "resolve", "restore", "set-model"]),
      detail: Schema.optionalKey(trimmed(1, 500)),
    }),
    scope: "internal",
    run: async (input, _context, command): Promise<AppControlResult> => {
      const result: Extract<
        AppControlResult,
        {
          command: "agent.action";
        }
      > = {
        ok: true,
        command,
        action: input.action,
      };
      if (input.detail) result.detail = input.detail;
      return result;
    },
  }),
];
