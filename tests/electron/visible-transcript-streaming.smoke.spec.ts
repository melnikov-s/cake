import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import {
  fixtureDefaultPreset,
  fixtureModelChange,
  fixtureTextReply,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { openSessionById, showSessions } from "./fixtures/workspace-navigation";
import { installLocalModelHttpGuard } from "./main-harness";

const repository = resolve(import.meta.dirname, "../..");
const ids = Array.from({ length: 4 }, (_, index) => `transcript-traffic-${index}`);
const viewed = ids[3]!;
const lastChunk = 40;
const prompt = (id: string) => `Run fixture for ${id}`;
const tail = (id: string) => `final answer for ${id}`;
const piece = (index: number) => ` word${index}`;
const chunk = (content: string, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture-model", choices: [{ index: 0, delta: { content }, finish_reason: finish }] })}\n\n`;

type WireSample = { method: string; sessionId: string; kind: string };

async function installWireProbe(app: ElectronApplication) {
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    const contents = window.webContents;
    const requests = new Map<string, { method: string; sessionId: string }>();
    const samples: WireSample[] = [];
    ipcMain.prependListener("cake:rpc:request", (event, request) => {
      if (event.sender !== contents) return;
      if (request._tag === "Interrupt") requests.delete(String(request.requestId));
      if (request._tag === "Request" && request.tag.startsWith("conversations.observe"))
        requests.set(String(request.id), {
          method: request.tag,
          sessionId: request.payload.sessionId,
        });
    });
    const send = contents.send.bind(contents);
    contents.send = (channel, frame) => {
      if (channel === "cake:rpc:response") {
        const target = requests.get(String(frame.requestId));
        if (frame._tag === "Exit") requests.delete(String(frame.requestId));
        if (frame._tag === "Chunk" && target)
          for (const value of frame.values)
            samples.push({
              ...target,
              kind: value._tag === "Event" ? value.event._tag : value._tag,
            });
      }
      send(channel, frame);
    };
    Object.assign(globalThis, { transcriptWire: { requests, samples } });
  });
}

for (const background of [true, false]) {
  test(`visible transcript traffic with ${background ? "three hidden turns" : "no hidden turns"}`, async ({}, testInfo) => {
    test.setTimeout(60_000);
    const baseline = process.env.CAKE_TRANSCRIPT_BASELINE_APP;
    const appRoot = baseline ?? process.env.CAKE_TRANSCRIPT_PROFILE_APP ?? repository;
    const root = await mkdtemp(join(tmpdir(), "cake-transcript-traffic-"));
    const project = join(root, "project");
    const cakeHome = join(root, "cake");
    const userData = join(root, "user-data");
    const directory = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
    const timestamp = new Date(0).toISOString();
    const streams = new Map<string, ServerResponse>();
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const data of request) body += data;
      response.writeHead(200, { "content-type": "text/event-stream" });
      const id = ids.find((candidate) => body.includes(prompt(candidate)));
      if (!id || streams.has(id)) return response.end(fixtureTextReply("Fixture title"));
      streams.set(id, response);
      response.write(chunk(`Opening ${id}`));
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await Promise.all(
      [project, userData, directory, join(cakeHome, "state")].map((path) =>
        mkdir(path, { recursive: true }),
      ),
    );
    await writeFixtureModels(cakeHome, { baseUrl: `${origin}/v1` });
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          { path: project, name: "Traffic project", addedAt: timestamp, lastOpenedAt: timestamp },
        ],
        ...fixtureDefaultPreset(),
      }),
    );
    await writeFile(
      join(userData, "window-state.json"),
      windowState({ project, sessionId: viewed, theme: "dark" }),
    );
    for (const id of ids)
      await writeFile(
        join(directory, `1970-01-01T00-00-00-000Z_${id}.jsonl`),
        [
          { type: "session", version: 3, id, timestamp, cwd: project },
          fixtureModelChange(timestamp),
          {
            type: "message",
            id: "seed",
            parentId: "model",
            timestamp,
            message: {
              role: "user",
              content: [{ type: "text", text: `Seed ${id}` }],
              timestamp: 0,
            },
          },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n",
      );
    const app = await electron.launch({
      args: [appRoot],
      cwd: appRoot,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    try {
      await installLocalModelHttpGuard(app, origin);
      const page = await app.firstWindow();
      await expect(
        page.getByRole("navigation", { name: "Projects and global utilities" }),
      ).toBeVisible();
      await installWireProbe(app);
      await page.addInitScript(() => {
        const react = { count: 0, renderDurationMs: 0, timedCommits: 0, commitDurationMs: 0 };
        // React's profiling build emits these timeline timestamps; ordinary builds do not.
        const timeStamp = console.timeStamp.bind(console);
        console.timeStamp = (
          ...args: [name?: string, start?: number, end?: number, ...extra: unknown[]]
        ) => {
          const [name, start, end] = args;
          if (name === "Commit" && start !== undefined && end !== undefined) {
            react.timedCommits++;
            react.commitDurationMs += end - start;
          }
          Reflect.apply(timeStamp, console, args);
        };
        Object.assign(window, {
          transcriptReact: react,
          __REACT_DEVTOOLS_GLOBAL_HOOK__: {
            supportsFiber: true,
            inject: () => 1,
            onCommitFiberRoot: (_id: number, root: { current: { actualDuration?: number } }) => {
              react.count++;
              react.renderDurationMs += root.current.actualDuration ?? 0;
            },
            onCommitFiberUnmount: () => {},
          },
        });
      });
      await page.reload();
      await page.setViewportSize({ width: 1600, height: 900 });
      for (const id of ids) {
        await openSessionById(page, id);
        await expect(
          page.locator(".transcript").getByText(`Seed ${id}`, { exact: true }),
        ).toBeVisible();
        const composer = page.getByRole("combobox", { name: "Message", exact: true });
        if (background || id === viewed) {
          await composer.fill(prompt(id));
          await composer.press("Enter");
          await expect.poll(() => streams.has(id)).toBe(true);
          await expect(
            page.locator(".transcript").getByText(`Opening ${id}`, { exact: true }),
          ).toBeVisible();
        }
        if (id !== viewed) await composer.fill(`Unsent draft in ${id}`);
      }
      const navigator = await showSessions(page);
      const row = (id: string) => navigator.locator(`.session-item[data-session-id="${id}"]`);
      if (background)
        for (const id of ids.slice(0, 3))
          await expect(row(id).getByRole("img", { name: "Running", exact: true })).toBeVisible();
      const activeTranscripts = () =>
        app.evaluate(() =>
          Array.from(
            (
              Reflect.get(globalThis, "transcriptWire").requests as Map<
                string,
                { method: string; sessionId: string }
              >
            ).values(),
          )
            .filter(({ method }) => method === "conversations.observe")
            .map(({ sessionId }) => sessionId),
        );
      if (!baseline) await expect.poll(activeTranscripts).toEqual([viewed]);

      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      const cpu = async () =>
        (await cdp.send("Performance.getMetrics")).metrics.find(
          ({ name }) => name === "TaskDuration",
        )!.value * 1000;
      const react = () =>
        page.evaluate(
          () =>
            ({ ...Reflect.get(window, "transcriptReact") }) as {
              count: number;
              renderDurationMs: number;
              timedCommits: number;
              commitDurationMs: number;
            },
        );
      const applied = () =>
        page.evaluate(
          () =>
            Reflect.get(window, "cakeTranscriptReducerSamples") as
              | Record<string, number>
              | undefined,
        );
      const samples = () =>
        app.evaluate(() =>
          (Reflect.get(globalThis, "transcriptWire").samples as WireSample[]).splice(0),
        );
      await samples();
      const startCpu = await cpu();
      const startReact = await react();
      const startApplied = await applied();
      const started = performance.now();
      for (let index = 1; index <= lastChunk; index++) {
        for (const stream of streams.values()) stream.write(chunk(piece(index)));
        // test-time: measurement — Pace incoming chunks to reproduce live transcript rendering load.
        await delay(24);
      }
      await expect(
        page.locator(".transcript").getByText(new RegExp(`Opening ${viewed}.*word${lastChunk}`)),
      ).toBeVisible();
      const rendererTaskMs = (await cpu()) - startCpu;
      const endReact = await react();
      const endApplied = await applied();
      const traffic = await samples();
      const received = Object.fromEntries(
        ids.map((id) => [
          id,
          traffic.filter((sample) => sample.sessionId === id && sample.kind === "PartUpdated")
            .length,
        ]),
      );
      expect(received[viewed]).toBeGreaterThan(0);
      if (!baseline) expect(ids.slice(0, 3).map((id) => received[id])).toEqual([0, 0, 0]);
      const appliedDeltas =
        endApplied &&
        Object.fromEntries(
          ids.map((id) => [id, (endApplied[id] ?? 0) - (startApplied?.[id] ?? 0)]),
        );
      if (appliedDeltas) expect(appliedDeltas).toEqual(received);
      const timedCommits = endReact.timedCommits - startReact.timedCommits;
      const result = {
        background,
        // test-time: measurement — Compare frame and wall time for the live streaming sample.
        wallMs: performance.now() - started,
        rendererTaskMs,
        received,
        applied: appliedDeltas ?? null,
        reactCommits: endReact.count - startReact.count,
        timedCommits,
        reactCommitMs: timedCommits
          ? endReact.commitDurationMs - startReact.commitDurationMs
          : null,
        reactRenderMs: timedCommits
          ? endReact.renderDurationMs - startReact.renderDurationMs
          : null,
      };
      expect(result.reactCommits).toBeGreaterThan(0);
      console.log(`transcript-traffic ${JSON.stringify(result)}`);
      await testInfo.attach("steady-state-transcript-traffic", {
        body: JSON.stringify(result, null, 2),
        contentType: "application/json",
      });

      for (const [id, stream] of streams)
        stream.end(chunk(` ${tail(id)}`) + chunk("", "stop") + "data: [DONE]\n\n");
      if (background)
        for (const id of ids.slice(0, 3))
          await expect(
            row(id).getByRole("img", { name: "Ready, unread", exact: true }),
          ).toBeVisible();
      for (const id of [ids[0]!, viewed, ids[0]!]) {
        await openSessionById(page, id);
        if (!baseline) await expect.poll(activeTranscripts).toEqual([id]);
        const transcript = page.locator(".transcript");
        await expect(transcript.getByText(`Seed ${id}`, { exact: true })).toHaveCount(1);
        if (background || id === viewed)
          await expect(transcript.getByText(new RegExp(tail(id)))).toHaveCount(1);
        if (id !== viewed)
          await expect(page.getByRole("combobox", { name: "Message", exact: true })).toHaveValue(
            `Unsent draft in ${id}`,
          );
      }
    } finally {
      await app.close();
      server.closeAllConnections();
      server.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}
