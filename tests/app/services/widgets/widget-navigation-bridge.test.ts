import { createRequire } from "node:module";
import { Option, Schema } from "effect";
import { expect, it, vi } from "vitest";
import { openedWidgetDocument } from "../../../../src/services/widgets/inline-widget-document-registry";
import { compileInlineWidget } from "../../../../src/services/widgets/inline-widget-service";
import type { ArtifactNavigationContext } from "../../../../src/contracts/artifacts/artifact-navigation-context";

interface BridgeWindow extends Window {
  ResizeObserver: unknown;
  MessageEvent: typeof MessageEvent;
}
// SAFETY: jsdom's documented public constructor; the package has no installed declarations.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html: string,
    options: { runScripts: "dangerously"; beforeParse(window: BridgeWindow): void },
  ) => { window: BridgeWindow };
};
interface ContextApi {
  getContext(): ArtifactNavigationContext | null;
  subscribeContext(listener: (context: ArtifactNavigationContext | null) => void): () => void;
}

it("runs the authored HTML context subscription with authenticated initial/live snapshots and unsubscribe, independently of saved state", async () => {
  const compiled = await compileInlineWidget("html", "<p>PR dashboard</p>", "artifact");
  const { window } = new JSDOM(openedWidgetDocument(compiled), {
    runScripts: "dangerously",
    beforeParse(window) {
      window.postMessage = () => {};
      window.ResizeObserver = class {
        observe() {}
        disconnect() {}
      };
    },
  });
  try {
    // SAFETY: this is the API installed by the compiled document under test.
    const api = Reflect.get(window, "cakeArtifact") as ContextApi;
    expect(api.getContext()).toBeNull();
    const changes = vi.fn();
    const unsubscribe = api.subscribeContext(changes);
    const context: ArtifactNavigationContext = {
      windowId: "window-a",
      project: { path: "/a", name: "A" },
      session: null,
    };
    const send = (
      value: ArtifactNavigationContext,
      token = compiled.token,
      source: Window | null = window,
    ) =>
      window.dispatchEvent(
        new window.MessageEvent("message", {
          source,
          data: { source: "cake-artifact-host", token, type: "context", value },
        }),
      );
    send(context, "wrong-token");
    send(context, compiled.token, null);
    expect(api.getContext()).toBeNull();
    send(context);
    expect(api.getContext()).toEqual(context);
    expect(changes).toHaveBeenCalledExactlyOnceWith(context);
    expect(Object.isFrozen(api.getContext())).toBe(true);
    expect(Object.isFrozen(api.getContext()?.project)).toBe(true);
    send(context);
    expect(changes).toHaveBeenCalledTimes(1);
    const next = {
      ...context,
      project: { path: "/b", name: "B" },
      session: { sessionId: "b1", kind: "project-session" as const },
    };
    send(next);
    expect(changes).toHaveBeenLastCalledWith(next);
    unsubscribe();
    send(context);
    expect(changes).toHaveBeenCalledTimes(2);
    expect(api.getContext()).toEqual(context);
  } finally {
    window.close();
  }
});

it("rerenders the real React useArtifact context hook on navigation without remounting the authored view", async () => {
  const compiled = await compileInlineWidget(
    "react",
    `
    import { useArtifact } from "@cake/artifact-sdk";
    import { useState } from "react";
    export default function Dashboard() {
      const { context } = useArtifact();
      const [mount] = useState(() => "same mount");
      return <p>{mount}: {context?.project?.path ?? "no project"}/{context?.session?.sessionId ?? "no session"}</p>;
    }
  `,
    "artifact",
  );
  const { window } = new JSDOM(openedWidgetDocument(compiled), {
    runScripts: "dangerously",
    beforeParse(window) {
      window.postMessage = () => {};
      window.ResizeObserver = class {
        observe() {}
        disconnect() {}
      };
    },
  });
  try {
    const send = (project: string, sessionId: string) =>
      window.dispatchEvent(
        new window.MessageEvent("message", {
          source: window,
          data: {
            source: "cake-artifact-host",
            token: compiled.token,
            type: "context",
            value: {
              windowId: "window-a",
              project: { path: project, name: project },
              session: { sessionId, kind: "project-session" },
            },
          },
        }),
      );
    send("/a", "a1");
    await vi.waitFor(() => expect(window.document.body.textContent).toContain("same mount: /a/a1"));
    const element = window.document.querySelector("p");
    send("/b", "b1");
    await vi.waitFor(() => expect(window.document.body.textContent).toContain("same mount: /b/b1"));
    expect(window.document.querySelector("p")).toBe(element);
  } finally {
    window.close();
  }
});

it("runs the shared SDK's structured calls, hydrated current-session API and event disposal", async () => {
  const compiled = await compileInlineWidget("html", "<p>SDK</p>", "artifact");
  const wire = Schema.Struct({
    type: Schema.Literals(["widget-subscribe", "widget-unsubscribe", "artifact-cake-call"]),
    value: Schema.Struct({
      id: Schema.optionalKey(Schema.String),
      subscriptionId: Schema.optionalKey(Schema.String),
    }),
  });
  const sent: (typeof wire.Type)[] = [];
  const { window } = new JSDOM(openedWidgetDocument(compiled), {
    runScripts: "dangerously",
    beforeParse(window) {
      window.postMessage = (message) => {
        const parsed = Schema.decodeUnknownOption(wire)(message);
        if (Option.isSome(parsed)) sent.push(parsed.value);
      };
      window.ResizeObserver = class {
        observe() {}
        disconnect() {}
      };
    },
  });
  try {
    // SAFETY: compiled source under test installs this public SDK.
    const cake = Reflect.get(window, "cake") as unknown as {
      tools: { call(command: string, input: object): Promise<unknown> };
      session: {
        getCurrent(): Promise<unknown>;
        subscribeCurrent(listener: (session: unknown) => void): Promise<() => void>;
      };
      events: {
        subscribe(
          topic: string,
          filter: object,
          listener: (event: unknown) => void,
        ): Promise<() => void>;
      };
    };
    const host = (type: string, value: unknown, token = compiled.token) =>
      window.dispatchEvent(
        new window.MessageEvent("message", {
          source: window,
          data: { source: "cake-artifact-host", token, type, value },
        }),
      );
    let hydrated = false;
    const current = cake.session.getCurrent().then((value) => {
      hydrated = true;
      return value;
    });
    await Promise.resolve();
    expect(hydrated).toBe(false);
    host("context", { session: { sessionId: "one", kind: "project-session" } });
    expect(await current).toEqual({ sessionId: "one", kind: "project-session" });
    const sessions = vi.fn();
    const stopSession = await cake.session.subscribeCurrent(sessions);
    host("context", { session: null });
    expect(sessions).toHaveBeenLastCalledWith(null);
    stopSession();
    host("context", { session: { sessionId: "two", kind: "project-chat" } });
    expect(sessions).toHaveBeenCalledTimes(2);

    const call = cake.tools.call("sessions.list", {});
    const callId = sent.find((entry) => entry.type === "artifact-cake-call")!.value.id;
    host("call-result", {
      id: callId,
      ok: true,
      result: { sessions: [{ sessionId: "canonical" }], total: 1 },
    });
    expect(await call).toEqual({ sessions: [{ sessionId: "canonical" }], total: 1 });

    const listener = vi.fn();
    const subscription = cake.events.subscribe("session.changed", {}, listener);
    const request = sent.find((entry) => entry.type === "widget-subscribe")!.value;
    host("call-result", { id: request.id, ok: true, result: { subscribed: true } });
    const unsubscribe = await subscription;
    host(
      "widget-update",
      { id: request.subscriptionId, update: { kind: "ready", topic: "session.changed" } },
      "wrong-token",
    );
    expect(listener).not.toHaveBeenCalled();
    host("widget-update", {
      id: request.subscriptionId,
      update: { kind: "ready", topic: "session.changed" },
    });
    expect(listener).toHaveBeenCalledOnce();
    unsubscribe();
    expect(sent.at(-1)).toMatchObject({
      type: "widget-unsubscribe",
      value: { subscriptionId: request.subscriptionId },
    });
    host("widget-update", {
      id: request.subscriptionId,
      update: { kind: "ready", topic: "session.changed" },
    });
    expect(listener).toHaveBeenCalledOnce();
  } finally {
    window.close();
  }
});

it("exposes cake.composer.attach/targets as host requests carrying only the widget's item", async () => {
  const compiled = await compileInlineWidget("html", "<p>SDK</p>", "artifact");
  const sent: { type: string; value: { id: string; item?: unknown } }[] = [];
  const { window } = new JSDOM(openedWidgetDocument(compiled), {
    runScripts: "dangerously",
    beforeParse(window) {
      window.postMessage = (message: { type: string; value: { id: string; item?: unknown } }) => {
        if (message.type === "composer-attach" || message.type === "composer-targets")
          sent.push(message);
      };
      window.ResizeObserver = class {
        observe() {}
        disconnect() {}
      };
    },
  });
  try {
    // SAFETY: compiled source under test installs this public SDK.
    const cake = Reflect.get(window, "cake") as unknown as {
      composer: { attach(item: unknown): Promise<unknown>; targets(): Promise<unknown> };
    };
    const host = (value: unknown) =>
      window.dispatchEvent(
        new window.MessageEvent("message", {
          source: window,
          data: { source: "cake-artifact-host", token: compiled.token, type: "call-result", value },
        }),
      );
    const item = { label: "#1 Fix", itemId: "1", data: { number: 1 } };
    const attach = cake.composer.attach(item);
    expect(sent).toEqual([
      expect.objectContaining({
        type: "composer-attach",
        token: compiled.token,
        value: { id: expect.any(String), item },
      }),
    ]);
    const result = { ok: true, duplicate: false, sent: false, target: { sessionId: "s" } };
    host({ id: sent[0]!.value.id, ok: true, result });
    expect(await attach).toEqual(result);
    const targets = cake.composer.targets();
    expect(sent[1]).toEqual(
      expect.objectContaining({ type: "composer-targets", value: { id: expect.any(String) } }),
    );
    host({ id: sent[1]!.value.id, ok: true, result: [] });
    expect(await targets).toEqual([]);
    expect(Object.isFrozen(cake.composer)).toBe(true);
  } finally {
    window.close();
  }
});

it("saves changes from the real React hook, for the version that was drawn unless the widget names one", async () => {
  const compiled = await compileInlineWidget(
    "react",
    `
    import { useArtifactState } from "@cake/artifact-sdk";
    import { useState } from "react";
    export default function Board() {
      const { value, hydrated, version, update } = useArtifactState({ title: "Seed" });
      const [notice, setNotice] = useState("");
      const save = (...rest) => update([{ op: "set", path: "/title", value: "Mine" }], ...rest)
        .catch((error) => setNotice(error.conflict.path + " is now " + cakeArtifact.getSnapshot().value.title));
      if (!hydrated) return null;
      return <main><p>{value.title} {version} {notice}</p>
        <button id="now" onClick={() => save()} /><button id="old" onClick={() => save(1)} /></main>;
    }
  `,
    "artifact",
  );
  type Message = { type: string; value: { id: string } & Record<string, unknown> };
  const sent: Message[] = [];
  const { window } = new JSDOM(openedWidgetDocument(compiled), {
    runScripts: "dangerously",
    beforeParse(window) {
      window.postMessage = (message: Message) => {
        if (message.type.startsWith("artifact-state-")) sent.push(message);
      };
      window.ResizeObserver = class {
        observe() {}
        disconnect() {}
      };
    },
  });
  try {
    const answer = (value: object) =>
      window.dispatchEvent(
        new window.MessageEvent("message", {
          source: window,
          data: {
            source: "cake-artifact-host",
            token: compiled.token,
            type: "state-result",
            value: { id: sent.at(-1)!.value.id, ...value },
          },
        }),
      );
    const shows = (text: string) =>
      vi.waitFor(() => expect(window.document.querySelector("p")?.textContent).toBe(text));
    const click = (id: string) =>
      window.document.querySelector<HTMLButtonElement>(`#${id}`)!.click();
    const edits = [{ op: "set", path: "/title", value: "Mine" }];
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    answer({ ok: true, state: { version: 0, value: null } });
    await shows("Seed 0 ");
    click("now");
    expect(sent.at(-1)).toMatchObject({
      type: "artifact-state-update",
      value: { edits, expectedVersion: 0, initial: { title: "Seed" } },
    });
    answer({ ok: true, state: { version: 2, value: { title: "Mine" } } });
    await shows("Mine 2 ");
    click("old");
    expect(sent.at(-1)!.value).toEqual({ id: expect.any(String), edits, expectedVersion: 1 });
    answer({ ok: false, error: "Refused", conflict: { path: "/title", version: 3 } });
    // The newest state is there before the widget hears of the clash.
    await vi.waitFor(() => expect(sent.at(-1)!.type).toBe("artifact-state-read"));
    answer({ ok: true, state: { version: 3, value: { title: "Theirs" } } });
    await shows("Theirs 3 /title is now Theirs");
  } finally {
    window.close();
  }
});
