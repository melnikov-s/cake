import { Schema } from "effect";
import { ArtifactLineageId } from "../../../src/contracts/artifacts/artifact-lineage";
import { automation, automationDefinition, automationId } from "./fixtures/automation-fixtures";
import { hostConnection } from "../../helpers/hostConnection";
import type { FromClientEncoded, FromServerEncoded, RequestEncoded } from "effect/rpc/RpcMessage";
import { describe, expect, it, vi } from "vitest";
import { makeClient } from "../../../src/renderer/client/ClientLive";
import { makeRuntime } from "../../../src/renderer/runtime";
import type { Client } from "../../../src/renderer/client/Client";
import { ClientError } from "../../../src/renderer/client/Client";

function harness(
  onRequest: (message: RequestEncoded, respond: (message: FromServerEncoded) => void) => void,
) {
  const messages: FromClientEncoded[] = [];
  const listeners = new Set<(message: unknown) => void>();
  const interrupted = Promise.withResolvers<void>();
  const runtime = makeRuntime({
    send(message) {
      messages.push(message);
      if (message._tag === "Interrupt") interrupted.resolve();
      if (message._tag !== "Request") return;
      const respond = (response: FromServerEncoded) => {
        for (const listener of listeners) listener(response);
      };
      onRequest(message, respond);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  return { runtime, client: makeClient(runtime), messages, interrupted };
}

const requests = (messages: FromClientEncoded[]) =>
  messages.filter(
    (message): message is RequestEncoded =>
      message._tag === "Request" &&
      message.tag !== "application.reportProblem" &&
      message.tag !== "application.reportMessage",
  );

const presetId = "00000000-0000-4000-8000-000000000001";

describe("generated renderer command adaptation", () => {
  it.each([
    ["extensions", (client: Client) => client.piSettings.extensions()],
    [
      "state read",
      (client: Client) =>
        client.artifacts.stateRead({
          sessionId: "session",
          lineageId: Schema.decodeUnknownSync(ArtifactLineageId)(presetId),
        }),
    ],
    [
      "board entries",
      (client: Client) =>
        client.artifacts.boardEntries({
          lineageId: Schema.decodeUnknownSync(ArtifactLineageId)(presetId),
        }),
    ],
    [
      "board body",
      (client: Client) =>
        client.artifacts.boardBody({
          lineageId: Schema.decodeUnknownSync(ArtifactLineageId)(presetId),
          sequence: 1,
        }),
    ],
    [
      "board receipts",
      (client: Client) =>
        client.artifacts.boardReceipts({
          lineageId: Schema.decodeUnknownSync(ArtifactLineageId)(presetId),
          sequence: 1,
        }),
    ],
    ["widget release", (client: Client) => client.inlineWidgets.release(presetId)],
    [
      "widget compile",
      (client: Client) => client.inlineWidgets.compile("html", "<p>Hi</p>", "display"),
    ],
    [
      "composing presence",
      (client: Client) => client.cakeChats.setComposing({ sessionId: "session", composing: true }),
    ],
    [
      "section index",
      (client: Client) => client.sessionChats.chatSections({ sessionId: "session" }),
    ],
    [
      "to-do lookup",
      (client: Client) => client.projectTodos.lookup({ scope: "/a", ids: [presetId] }),
    ],
    ["to-do reconciliation", (client: Client) => client.projectTodos.reconcile({ scope: "/a" })],
    ["read marker", (client: Client) => client.workspaces.setSessionUnread("session", false)],
  ] as const)("does not block sends or replay a failed routine %s", async (_name, invoke) => {
    let fail = true;
    const test = harness((message, respond) => {
      if (fail) throw new Error("Simulated connection loss");
      respond({ _tag: "Exit", requestId: message.id, exit: { _tag: "Success", value: presetId } });
    });
    const client = makeClient(test.runtime, {
      kind: "remote",
      connection: hostConnection(),
    });
    try {
      await expect(invoke(client)).rejects.toBeInstanceOf(ClientError);
      expect(requests(test.messages)).toHaveLength(1);
      fail = false;
      await client.sessionChats.prompt({
        sessionId: "session",
        text: "Next",
        attachments: [],
        renderUserMessageAsMarkdown: false,
      });
      expect(requests(test.messages)).toHaveLength(2);
      expect(requests(test.messages)[1]?.tag).toBe("sessionChats.prompt");
    } finally {
      await test.runtime.dispose();
    }
  });

  it("sends after a section index request was cancelled", async () => {
    const test = harness((message, respond) => {
      if (message.tag === "sessionChats.chatSections") return;
      respond({ _tag: "Exit", requestId: message.id, exit: { _tag: "Success", value: presetId } });
    });
    const client = makeClient(test.runtime, {
      kind: "remote",
      connection: hostConnection(),
    });
    try {
      const reader = new AbortController();
      const index = client.sessionChats.chatSections(
        { sessionId: "session" },
        { signal: reader.signal },
      );
      reader.abort();
      await expect(index).rejects.toMatchObject({ kind: "interrupted" });
      await client.sessionChats.prompt({
        sessionId: "session",
        text: "Next",
        attachments: [],
        renderUserMessageAsMarkdown: false,
      });
      expect(requests(test.messages).map(({ tag }) => tag)).toContain("sessionChats.prompt");
    } finally {
      await test.runtime.dispose();
    }
  });

  it.each([
    {
      _tag: "ResolutionRejected",
      operation: "resolve",
      sessionIds: ["child"],
      message: "Resolve the root instead",
    },
    {
      _tag: "ResolutionCleanupFailed",
      operation: "resolve",
      resolvedSessionIds: ["root", "child"],
      cleanupFailures: [{ workingDirectory: "/child-tree", message: "Checkout busy" }],
      message: "Resolution committed; cleanup failed",
    },
  ])(
    "preserves $_tag identities and details through encoded RPC and the real Client",
    async (failure) => {
      // Fork's existing resolveSource path invokes the same lifecycle operation.
      for (const action of ["resolve", "fork"] as const) {
        const test = harness((message, respond) =>
          respond({
            _tag: "Exit",
            requestId: message.id,
            exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: failure }] },
          }),
        );
        try {
          const result =
            action === "resolve"
              ? test.client.projectSessions.resolve({ sessionId: "root" })
              : test.client.projectSessions.fork({
                  sessionId: "root",
                  entryId: "entry",
                  resolveSource: true,
                });
          await expect(result).rejects.toMatchObject({
            kind: "rejected",
            operation: `projectSessions.${action}`,
            domainFailure: failure,
          });
          expect(requests(test.messages)).toHaveLength(1);
        } finally {
          await test.runtime.dispose();
        }
      }
    },
  );

  it("preserves the classified dictation failure through encoded RPC and the Promise Client", async () => {
    const failure = {
      _tag: "DictationError",
      code: "engine-timeout",
      message: "Native speech engine timed out",
    };
    const test = harness((message, respond) =>
      respond({
        _tag: "Exit",
        requestId: message.id,
        exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: failure }] },
      }),
    );
    try {
      await expect(
        test.client.dictation.transcribe({ utteranceId: "field", pcm: "", final: false }),
      ).rejects.toMatchObject({
        kind: "rejected",
        operation: "dictation.transcribe",
        dictationFailure: failure,
      });
      expect(requests(test.messages)).toHaveLength(1);
    } finally {
      await test.runtime.dispose();
    }
  });

  it("decodes committed IDs and both batch failure lists", async () => {
    const result = {
      projectPath: "/project",
      workingDirectory: "/tree",
      resolvedSessionIds: ["done"],
      failures: [{ sessionIds: ["busy"], message: "Turn active" }],
      cleanupFailures: [
        {
          _tag: "ResolutionCleanupFailed",
          operation: "resolveWorkingDirectory",
          resolvedSessionIds: ["done"],
          cleanupFailures: [{ workingDirectory: "/tree", message: "Busy" }],
          message: "Resolved with cleanup failure",
        },
      ],
    };
    const test = harness((message, respond) =>
      respond({ _tag: "Exit", requestId: message.id, exit: { _tag: "Success", value: result } }),
    );
    try {
      expect(
        await test.client.projectSessions.resolveWorkingDirectory({ workingDirectory: "/tree" }),
      ).toMatchObject(result);
      expect(requests(test.messages)).toHaveLength(1);
    } finally {
      await test.runtime.dispose();
    }
  });

  it("encodes zero, scalar, optional, multiple and object arguments without sending command options", async () => {
    const test = harness((message, respond) => {
      const value =
        message.tag === "modelPresets.setDefault"
          ? { presets: [] }
          : message.tag === "application.getHomeDirectory"
            ? "/home/test"
            : null;
      respond({ _tag: "Exit", requestId: message.id, exit: { _tag: "Success", value } });
    });
    const options = { signal: new AbortController().signal };
    try {
      expect(await test.client.application.getHomeDirectory(options)).toBe("/home/test");
      await test.client.speechOutput.installLocal(options);
      await test.client.speechOutput.removeLocal(options);
      await test.client.speechOutput.setSpeed(1.1, options);
      await test.client.modelPresets.setDefault(undefined, options);
      await test.client.modelPresets.setDefault(presetId, options);
      await test.client.projectSessions.respondControl(
        "session",
        presetId,
        { accepted: true },
        options,
      );
      await test.client.sessionChats.abort({ sessionId: "session", stop: { by: "user" } }, options);
      expect(requests(test.messages).map(({ tag, payload }) => ({ tag, payload }))).toEqual([
        { tag: "application.getHomeDirectory", payload: null },
        { tag: "speechOutput.installLocal", payload: null },
        { tag: "speechOutput.removeLocal", payload: null },
        { tag: "speechOutput.setSpeed", payload: { speed: 1.1 } },
        { tag: "modelPresets.setDefault", payload: { id: null } },
        { tag: "modelPresets.setDefault", payload: { id: presetId } },
        {
          tag: "projectSessions.respondControl",
          payload: { sessionId: "session", controlRequestId: presetId, result: { accepted: true } },
        },
        { tag: "sessionChats.abort", payload: { sessionId: "session", stop: { by: "user" } } },
      ]);
    } finally {
      await test.runtime.dispose();
    }
  });

  it("rejects invalid payloads before dispatch while valid calls still execute", async () => {
    const test = harness((message, respond) => {
      respond({ _tag: "Exit", requestId: message.id, exit: { _tag: "Success", value: null } });
    });
    try {
      await expect(test.client.speechOutput.setSpeed(9)).rejects.toBeInstanceOf(ClientError);
      expect(requests(test.messages)).toEqual([]);
      await test.client.speechOutput.setSpeed(1.2);
      expect(requests(test.messages)).toHaveLength(1);
    } finally {
      await test.runtime.dispose();
    }
  });

  it("translates schema-decoded typed failures without replaying the command", async () => {
    const test = harness((message, respond) => {
      respond({
        _tag: "Exit",
        requestId: message.id,
        exit: {
          _tag: "Failure",
          cause: [
            {
              _tag: "Fail",
              error: {
                _tag: "SpeechOutputError",
                kind: "storage",
                message: "Cannot save settings",
              },
            },
          ],
        },
      });
    });
    try {
      await expect(test.client.speechOutput.setSpeed(1.1)).rejects.toMatchObject({
        kind: "rejected",
        operation: "speechOutput.setSpeed",
        message: "Cannot save settings",
      });
      expect(requests(test.messages)).toHaveLength(1);
    } finally {
      await test.runtime.dispose();
    }
  });

  it("forwards AbortSignal through a generated zero-payload command to RPC interruption", async () => {
    const started = Promise.withResolvers<void>();
    const test = harness(() => started.resolve());
    const controller = new AbortController();
    try {
      const pending = test.client.speechOutput.installLocal({ signal: controller.signal });
      const rejected = expect(pending).rejects.toMatchObject({
        kind: "interrupted",
        operation: "speechOutput.installLocal",
      });
      await started.promise;
      controller.abort();
      await rejected;
      await test.interrupted.promise;
      const request = requests(test.messages)[0];
      expect(test.messages).toContainEqual({ _tag: "Interrupt", requestId: request?.id });
      expect(requests(test.messages)).toHaveLength(1);
    } finally {
      await test.runtime.dispose();
    }
  });

  it("retains remote attachment upload before dispatching a turn through its explicit adapter", async () => {
    const reference = `cake-upload:${presetId}`;
    const test = harness((message, respond) => {
      const value =
        message.tag === "attachmentUploads.open"
          ? { id: presetId }
          : message.tag === "attachmentUploads.finish"
            ? { reference }
            : message.tag === "sessionChats.prompt"
              ? presetId
              : null;
      respond({ _tag: "Exit", requestId: message.id, exit: { _tag: "Success", value } });
    });
    const client = makeClient(test.runtime, {
      kind: "remote",
      connection: hostConnection(),
    });
    try {
      expect(
        await client.sessionChats.prompt({
          sessionId: "session",
          text: "Review image",
          renderUserMessageAsMarkdown: false,
          attachments: [{ kind: "image", name: "image.png", mimeType: "image/png", data: "AAAA" }],
        }),
      ).toBe(presetId);
      const dispatched = requests(test.messages);
      expect(dispatched.map(({ tag }) => tag)).toEqual([
        "attachmentUploads.open",
        "attachmentUploads.chunk",
        "attachmentUploads.finish",
        "sessionChats.prompt",
      ]);
      expect(dispatched[0]?.payload).toEqual({
        kind: "image",
        name: "image.png",
        size: 3,
        mimeType: "image/png",
      });
      expect(dispatched[1]?.payload).toEqual({ id: presetId, offset: 0, data: "AAAA" });
      expect(dispatched[3]?.payload).toMatchObject({
        attachments: [{ kind: "image", name: "image.png", mimeType: "image/png", data: reference }],
      });
    } finally {
      await test.runtime.dispose();
    }
  });

  it.each(["create", "update"] as const)(
    "uploads automation task attachments before %s without changing explicit settings",
    async (operation) => {
      const reference = `cake-upload:${presetId}`;
      const test = harness((message, respond) => {
        const value =
          message.tag === "attachmentUploads.open"
            ? { id: presetId }
            : message.tag === "attachmentUploads.finish"
              ? { reference }
              : message.tag === `automations.${operation}`
                ? automation()
                : null;
        respond({ _tag: "Exit", requestId: message.id, exit: { _tag: "Success", value } });
      });
      const client = makeClient(test.runtime, {
        kind: "remote",
        connection: hostConnection(),
      });
      const definition = automationDefinition({
        task: {
          ...automationDefinition().task,
          attachments: [{ kind: "image", name: "image.png", mimeType: "image/png", data: "AAAA" }],
        },
      });
      try {
        if (operation === "create")
          await client.automations.create({ definition, initialState: "paused" });
        else await client.automations.update({ automationId, definition });
        const dispatched = requests(test.messages);
        expect(dispatched.map(({ tag }) => tag)).toEqual([
          "attachmentUploads.open",
          "attachmentUploads.chunk",
          "attachmentUploads.finish",
          `automations.${operation}`,
        ]);
        expect(dispatched[3]?.payload).toMatchObject({
          definition: {
            ...definition,
            task: {
              ...definition.task,
              attachments: [
                { kind: "image", name: "image.png", mimeType: "image/png", data: reference },
              ],
            },
          },
        });
      } finally {
        await test.runtime.dispose();
      }
    },
  );

  it("preserves canonical automation input references on a later remote edit without reuploading", async () => {
    const reference = {
      kind: "input" as const,
      id: presetId,
      name: "guide.md",
      mimeType: "text/markdown",
      byteLength: 12,
    };
    const definition = automationDefinition({
      task: { ...automationDefinition().task, attachments: [reference] },
    });
    const test = harness((message, respond) =>
      respond({
        _tag: "Exit",
        requestId: message.id,
        exit: { _tag: "Success", value: automation({ definition }) },
      }),
    );
    const client = makeClient(test.runtime, {
      kind: "remote",
      connection: hostConnection(),
    });
    try {
      await client.automations.update({ automationId, definition });
      expect(requests(test.messages).map(({ tag }) => tag)).toEqual(["automations.update"]);
      expect(requests(test.messages)[0]?.payload).toMatchObject({
        definition: { task: { attachments: [reference] } },
      });
    } finally {
      await test.runtime.dispose();
    }
  });

  it("does not retry failed synthesis after delivering an audio chunk", async () => {
    const audio = { encoding: "pcm_s16le" as const, sampleRate: 24_000, pcm: "AAAA" };
    const consumed: (typeof audio)[] = [];
    const test = harness((message, respond) => {
      respond({ _tag: "Chunk", requestId: message.id, values: [audio] });
      respond({
        _tag: "Exit",
        requestId: message.id,
        exit: {
          _tag: "Failure",
          cause: [
            {
              _tag: "Fail",
              error: {
                _tag: "SpeechOutputError",
                kind: "network",
                message: "Synthesis disconnected",
              },
            },
          ],
        },
      });
    });
    try {
      await expect(
        test.client.speechOutput.synthesize({ text: "Hello" }, async (chunk) => {
          consumed.push(chunk);
        }),
      ).rejects.toMatchObject({ kind: "rejected", operation: "speechOutput.synthesize" });
      expect(consumed).toEqual([audio]);
      expect(requests(test.messages)).toHaveLength(1);
    } finally {
      await test.runtime.dispose();
    }
  });

  it("keeps one-shot synthesis on the ordered, non-retrying Stream consumer", async () => {
    const audio = { encoding: "pcm_s16le" as const, sampleRate: 24_000, pcm: "AAAA" };
    const consumed: (typeof audio)[] = [];
    const test = harness((message, respond) => {
      respond({ _tag: "Chunk", requestId: message.id, values: [audio, audio] });
      respond({ _tag: "Exit", requestId: message.id, exit: { _tag: "Success", value: null } });
    });
    try {
      await test.client.speechOutput.synthesize({ text: "Hello" }, async (chunk) => {
        consumed.push(chunk);
      });
      expect(consumed).toEqual([audio, audio]);
      expect(requests(test.messages)).toHaveLength(1);
    } finally {
      await test.runtime.dispose();
    }
  });

  it("answers other requests while playback holds back the audio of a long answer", async () => {
    const audio = { encoding: "pcm_s16le" as const, sampleRate: 24_000, pcm: "AAAA" };
    const played = Promise.withResolvers<void>();
    let consumed = 0;
    const test = harness((message, respond) => {
      if (message.tag === "dictation.detectSpeech") {
        respond({
          _tag: "Exit",
          requestId: message.id,
          exit: { _tag: "Success", value: true },
        });
        return;
      }
      for (let sent = 0; sent < 100; sent += 25)
        respond({
          _tag: "Chunk",
          requestId: message.id,
          values: [audio, ...Array(24).fill(audio)],
        });
      respond({ _tag: "Exit", requestId: message.id, exit: { _tag: "Success", value: null } });
    });
    try {
      const speaking = test.client.speechOutput.synthesize({ text: "Hello" }, async () => {
        consumed++;
        await played.promise;
      });
      await vi.waitFor(() => expect(consumed).toBe(1));
      await expect(
        test.client.dictation.detectSpeech({ captureId: crypto.randomUUID(), pcm: "AAAA" }),
      ).resolves.toBe(true);
      expect(consumed).toBe(1);
      played.resolve();
      await speaking;
      expect(consumed).toBe(100);
    } finally {
      played.resolve();
      await test.runtime.dispose();
    }
  });
});
