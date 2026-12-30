import { computed, observable, Store, untracked } from "r-state-tree";
import {
  decodeArtifactRevisionNumber,
  parseArtifactRef,
} from "../../contracts/artifacts/artifact-lineage";
import type { WidgetTemplateCheck } from "../../contracts/widgets/widget-template";
import { ClientError, type Client } from "../client/Client";
import type { ToastStore } from "./ToastStore";
import type { WidgetViewStore } from "./WidgetViewStore";

/** A widget that was just compared is not compared again when it scrolls back into view. */
const FRESH_MS = 60_000;

interface Check {
  at: number;
  /** The newest revision that was shown when it started. */
  revision: number;
  result?: WidgetTemplateCheck;
}
interface Shown {
  readonly key: string;
  readonly sessionId: string;
  readonly lineageId: WidgetViewStore["source"]["origin"]["lineageId"];
  readonly revision: number;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Whether the widgets of this window can get a newer version of their template, and the update.
 * The backend compares files. It is asked when a widget, a revision or its chat opens, after a
 * template changed, after a reconnect, and when the user returns to the window.
 */
export class WidgetTemplateUpdatesStore extends Store<{
  client: Pick<Client, "artifacts">;
  toasts: Pick<ToastStore, "show">;
  views(): readonly WidgetViewStore[];
  chatOpen(sessionId: string): boolean;
}> {
  private readonly checks = observable(new Map<string, Check>());
  private readonly updating = observable(new Set<string>());

  constructor(props: WidgetTemplateUpdatesStore["props"]) {
    super(props);
    this.effect(() => {
      const { shown } = this;
      untracked(() => {
        for (const widget of shown) this.check(widget);
      });
    });
    this.effect(() => {
      const returned = () => {
        if (document.visibilityState === "visible")
          for (const widget of this.shown) this.check(widget);
      };
      window.addEventListener("focus", returned);
      document.addEventListener("visibilitychange", returned);
      return () => {
        window.removeEventListener("focus", returned);
        document.removeEventListener("visibilitychange", returned);
      };
    });
  }

  /** Each widget once for each chat, with the newest revision that is open. */
  @computed private get shown(): Shown[] {
    const widgets = new Map<string, Shown>();
    for (const { source } of this.props.views()) {
      const { chat, origin } = source;
      if (!chat || !this.props.chatOpen(chat.sessionId)) continue;
      const key = this.keyOf(source);
      const { lineageId, revision } = origin;
      if ((widgets.get(key)?.revision ?? 0) < revision)
        widgets.set(key, { key, sessionId: chat.sessionId, lineageId, revision });
    }
    return [...widgets.values()];
  }
  private keyOf({ origin, chat }: WidgetViewStore["source"]) {
    return `${chat?.sessionId}\n${origin.lineageId}`;
  }

  /** Forgets how fresh the results are. Buttons stay until the new ones arrive. */
  recheck() {
    for (const check of this.checks.values()) check.at = Number.NEGATIVE_INFINITY;
    for (const widget of this.shown) this.check(widget);
  }

  private check({ key, sessionId, lineageId, revision }: Shown) {
    const last = this.checks.get(key);
    if (last && last.revision >= revision && performance.now() - last.at < FRESH_MS) return;
    const check: Check = observable({
      at: performance.now(),
      revision,
      ...(last?.result ? { result: last.result } : null),
    });
    this.checks.set(key, check);
    void this.compare(lineageId, sessionId).then((result) => {
      if (!this.signal.aborted && this.checks.get(key) === check) check.result = result;
    });
  }
  private async compare(lineageId: Shown["lineageId"], sessionId: string) {
    try {
      return await this.props.client.artifacts.checkTemplate(
        { lineageId, sessionId },
        { signal: this.signal },
      );
    } catch {
      // Without an answer nothing is known, and an unreliable offer is worse than none.
      return undefined;
    }
  }

  /** What the toolbar of this view shows. Nothing for an older revision, or while one records. */
  offer(view: WidgetViewStore) {
    const { origin, chat } = view.source;
    if (!chat || !this.props.chatOpen(chat.sessionId)) return undefined;
    const result = this.checks.get(this.keyOf(view.source))?.result;
    if (!result?.updateAvailable) return undefined;
    if (result.exactRef !== `cake://artifact/${origin.lineageId}@r${origin.revision}`)
      return undefined;
    // A view with a recording keeps its revision, so the update would seem to do nothing there.
    if (
      this.props
        .views()
        .some((other) => other.recording && other.source.origin.lineageId === origin.lineageId)
    )
      return undefined;
    return { running: this.updating.has(origin.lineageId) };
  }

  async update(view: WidgetViewStore) {
    const { source, title } = view;
    const { chat } = source;
    const { lineageId } = source.origin;
    if (!chat || !this.offer(view) || this.updating.has(lineageId)) return;
    const { sessionId } = chat;
    const { client, toasts } = this.props;
    const coalesceKey = `widget-template-update:${lineageId}`;
    this.updating.add(lineageId);
    try {
      const { updated, exactRef, previousRef } = await client.artifacts.updateFromTemplate(
        { lineageId, sessionId },
        { signal: this.signal },
      );
      if (this.signal.aborted) return;
      const revision = parseArtifactRef(exactRef).revision;
      const previous = previousRef && parseArtifactRef(previousRef).revision;
      toasts.show({
        title: updated ? `${title} updated` : `${title} is up to date`,
        message: updated
          ? "It runs the newest version of its template. Its saved content is the same."
          : "It already runs the newest version of its template.",
        coalesceKey,
        ...(updated && revision && previous
          ? {
              action: {
                label: "Undo",
                run: () => this.undo({ lineageId, sessionId, title, revision, previous }),
              },
            }
          : null),
      });
    } catch (error) {
      if (this.signal.aborted) return;
      const lost = error instanceof ClientError && error.kind === "transport";
      toasts.show({
        tone: "error",
        title: `Could not update ${title}`,
        message: lost
          ? "The connection to Cake was lost, so the update may still finish."
          : `The widget stays as it was. ${message(error).slice(0, 500)}`,
        coalesceKey,
      });
    } finally {
      if (!this.signal.aborted) {
        this.updating.delete(lineageId);
        this.recheck();
      }
    }
  }

  /** Publishes the program from before the update again. Saved content is not part of a revision. */
  private async undo(input: {
    lineageId: Shown["lineageId"];
    sessionId: string;
    title: string;
    revision: number;
    previous: number;
  }) {
    const { lineageId, sessionId, title, revision, previous } = input;
    const coalesceKey = `widget-template-update:${lineageId}`;
    try {
      await this.props.client.artifacts.restore(
        {
          lineageId,
          sessionId,
          sourceRevision: decodeArtifactRevisionNumber(previous),
          expectedLatestRevision: revision,
        },
        { signal: this.signal },
      );
      this.props.toasts.show({
        title: `${title} runs its previous version again`,
        message: "What you saved after the update stays.",
        coalesceKey,
      });
    } catch (error) {
      this.props.toasts.show({
        tone: "error",
        title: `Could not undo the update of ${title}`,
        message: message(error),
        coalesceKey,
      });
    }
  }
}
