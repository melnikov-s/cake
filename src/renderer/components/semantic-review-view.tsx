import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { NestedChat } from "./nested-chat";
import { Textarea } from "./ui/textarea";
import { SegmentedControlButton, SegmentedControlGroup } from "./ui/segmented-control";
import { DiffView } from "./ai-elements/diff-view";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { CloseIcon } from "./ui/icons";
import { cn } from "../lib/utils";
import { isMacPlatform, nativeWindowControlsInset } from "../lib/platform";
import { DialogBackdrop } from "./ui/dialog";
import { ReviewArchitecture } from "./review-architecture";
import type { ReviewFile, ReviewDocument } from "../lib/semantic-review";
import { describeError } from "../lib/error-details";
import {
  reviewOutputLimit,
  reviewPathLimit,
  reviewSymbolLimit,
  type ReviewChatContext,
} from "../../contracts/reviews/review-chat-context";

const link = "text-left text-primary hover:underline";
function Tree({
  files,
  select,
  selected,
  prefix = "",
}: {
  files: ReviewFile[];
  select: (file: ReviewFile) => void;
  selected: string | undefined;
  prefix?: string;
}) {
  const groups = Map.groupBy(files, (f) => f.key.slice(prefix.length).split("/")[0]!);
  return (
    <>
      {Array.from(groups, ([name, rows]) =>
        rows[0]!.key === prefix + name ? (
          <button
            key={name}
            title={rows[0]!.key}
            aria-current={selected === rows[0]!.key}
            className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-muted aria-current:bg-accent"
            onClick={() => select(rows[0]!)}
          >
            <span className="flex-1 truncate font-mono">{name}</span>
            <span className="text-muted-foreground">{rows[0]!.status}</span>
          </button>
        ) : (
          <details open key={name}>
            <summary className="cursor-pointer py-1 text-muted-foreground">{name}</summary>
            <div className="pl-3">
              <Tree {...{ files: rows, select, selected, prefix: prefix + name + "/" }} />
            </div>
          </details>
        ),
      )}
    </>
  );
}
function changedLines(before: string, after: string) {
  const a = before ? before.split("\n") : [],
    b = after ? after.split("\n") : [];
  let i = 0,
    j = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  while (j < a.length - i && j < b.length - i && a[a.length - j - 1] === b[b.length - j - 1]) j++;
  return [
    ...a.slice(Math.max(0, i - 1), i).map((x) => "  " + x),
    ...a.slice(i, a.length - j).map((x) => "- " + x),
    ...b.slice(i, b.length - j).map((x) => "+ " + x),
    ...b.slice(b.length - j, b.length - j + 1).map((x) => "  " + x),
  ];
}
const fileStatus = { A: "Added", M: "Modified", D: "Deleted", E: "Existing dependency" };
export const SemanticReviewView = observer(function SemanticReviewView({
  doc,
  onClose,
}: {
  doc: ReviewDocument;
  onClose(): void;
}) {
  const root = useStore(RootStore);
  const nativeWindowControls = isMacPlatform && !root.props.browserHost;
  const dialog = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const fullscreen = root.fullscreenSurfaceStore;
  useLayoutEffect(() => {
    if (!dialog.current) return;
    const opener = document.activeElement;
    const release = fullscreen.open(doc.thread, dialog.current, onClose);
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      release();
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, [fullscreen, doc.thread, onClose]);
  const session = root.reviewsStore.discussionSession(doc.thread);
  const chat = session?.chatStore;
  const [index, setIndex] = useState(-1),
    [raw, setRaw] = useState(false),
    [complete, setComplete] = useState(false),
    [editor, setEditor] = useState<{ output: string; edited: boolean; suggestion?: string }>({
      output: "",
      edited: false,
    }),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const { output, suggestion } = editor;
  const allFiles = [...doc.files, ...doc.related];
  const file = allFiles[index];
  const main = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!session) return;
    session.captureReviewContext = (): ReviewChatContext => {
      if (complete) return { _tag: "Complete", output: output.slice(0, reviewOutputLimit) };
      if (!file) return { _tag: "Overview" };
      // Read native disclosure state at submission, including link-opened symbols.
      // A diff view, closed detail, or several open details selects no one symbol.
      const open = raw
        ? undefined
        : main.current?.querySelectorAll("details[data-review-symbol][open]");
      const name = open?.length === 1 ? open[0]?.getAttribute("data-review-symbol") : undefined;
      return {
        _tag: "File",
        path: file.key.slice(0, reviewPathLimit),
        ...(name ? { symbol: name.slice(0, reviewSymbolLimit) } : null),
      };
    };
    return () => {
      session.captureReviewContext = undefined;
    };
  }, [session, complete, output, file, raw]);
  function go(f: ReviewFile | undefined) {
    setComplete(false);
    setRaw(false);
    setIndex(f ? allFiles.indexOf(f) : -1);
  }
  const latest = chat?.parts.findLast(
    (p) =>
      p.kind === "text" &&
      p.role === "assistant" &&
      p.status === "complete" &&
      p.text.includes("</review-output>"),
  );
  const draft =
    latest?.kind === "text"
      ? latest.text.match(/<review-output>([\s\S]*?)<\/review-output>/)?.[1]?.trim()
      : undefined;
  useEffect(() => {
    if (draft !== undefined)
      setEditor((current) =>
        current.edited && current.output !== draft
          ? { ...current, suggestion: draft }
          : { output: draft, edited: false },
      );
  }, [draft, latest?.id]);
  async function action(fn: () => Promise<void | string>, ok: string) {
    setBusy(true);
    setNotice("");
    try {
      await fn();
      setNotice(ok);
    } catch (e) {
      setNotice(describeError(e).message);
    } finally {
      setBusy(false);
    }
  }
  const stats = doc.files.reduce(
    (s, f) => [s[0]! + (f.additions ?? 0), s[1]! + (f.deletions ?? 0)],
    [0, 0],
  );
  const groups = Map.groupBy(doc.files, (f) =>
    f.path.includes("/")
      ? f.path
          .split("/")
          .slice(0, -1)
          .slice(0, f.path.startsWith("src/") ? 2 : 1)
          .join("/")
      : "Project root",
  );
  const contracts = doc.files.filter((f) =>
    f.symbols.some((s) => s.group === "Removed" || s.group === "Modified function signatures"),
  );
  return (
    <DialogBackdrop
      ref={dialog}
      aria-label="Semantic review"
      // The default dialog grid can size its column to the review's intrinsic width.
      className="block p-0"
      onClose={onClose}
    >
      <section className="flex h-full min-h-0 w-full flex-col bg-background text-foreground">
        <header
          className={cn(
            "flex h-12 shrink-0 items-center gap-3 border-b border-border bg-sidebar px-4 text-xs max-[480px]:gap-1.5 max-[480px]:px-2",
            nativeWindowControls && [
              nativeWindowControlsInset,
              "box-content h-title-bar pl-[max(1rem,var(--window-controls-width))] [app-region:drag]",
            ],
          )}
        >
          <IconButton ref={closeButton} ariaLabel="Close review" onClick={onClose}>
            <CloseIcon size={16} />
          </IconButton>
          <strong className="shrink-0">Review</strong>
          <span aria-hidden="true">/</span>
          <span className="min-w-0 flex-1 truncate" title={doc.title}>
            {doc.title}
          </span>
          <span className="shrink-0 whitespace-nowrap">
            {doc.files.length} files · <span className="text-success">+{stats[0]}</span>{" "}
            <span className="text-destructive">−{stats[1]}</span>
          </span>
          <Button
            size="sm"
            className="shrink-0 [app-region:no-drag]"
            onClick={() => setComplete(!complete)}
          >
            {complete ? "← Back to review" : "Complete review →"}
          </Button>
        </header>
        <div className="flex min-h-0 flex-1">
          {!complete && (
            <nav
              aria-label="Changed files"
              className="w-[18%] shrink-0 overflow-auto border-r border-border bg-sidebar/70 p-3 text-xs"
            >
              <button
                className="mb-4 w-full rounded px-2 py-2 text-left font-semibold hover:bg-muted"
                onClick={() => go(undefined)}
              >
                Overview &amp; Diagram
              </button>
              <p className="mb-2 text-muted-foreground">Changed files</p>
              <Tree files={doc.files} select={go} selected={file?.key} />
            </nav>
          )}
          <main ref={main} className="min-w-0 flex-1 overflow-y-auto px-[4%] py-8 text-sm">
            <div className="mx-auto max-w-3xl space-y-5">
              {complete ? (
                <>
                  <h1 className="text-lg font-semibold">
                    What do you want to say to complete this review?
                  </h1>
                  <div className="flex items-center justify-between">
                    <label htmlFor="review-output">Review output prompt</label>
                    <button
                      className={link}
                      disabled={!chat || busy}
                      onClick={() =>
                        void action(
                          () =>
                            root.client.sessionChats.prompt({
                              sessionId: chat!.id,
                              text: `Draft the output from this review conversation. Current editable prompt:\n${output}`,
                              attachments: [],
                              renderUserMessageAsMarkdown: false,
                            }),
                          "Draft requested",
                        )
                      }
                    >
                      Draft from Review Chat
                    </button>
                  </div>
                  <Textarea
                    dictation
                    id="review-output"
                    className="min-h-[45vh] w-full resize-y rounded-md border border-border bg-muted/25 p-4 leading-relaxed"
                    value={output}
                    onChange={(e) => {
                      const value = e.target.value;
                      setEditor((current) => ({ ...current, output: value, edited: true }));
                    }}
                    placeholder="Write your review prompt…"
                  />
                  {suggestion !== undefined && (
                    <section className="space-y-2 rounded border border-border p-3">
                      <h2 className="font-medium">Suggested revision</h2>
                      <p className="whitespace-pre-wrap">{suggestion}</p>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setEditor({ output: suggestion, edited: false })}
                        >
                          Use suggested revision
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setEditor((current) => ({ output: current.output, edited: true }))
                          }
                        >
                          Keep my text
                        </Button>
                      </div>
                    </section>
                  )}
                  <div className="flex justify-end gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !output.trim()}
                      onClick={() =>
                        void action(() => navigator.clipboard.writeText(output), "Copied")
                      }
                    >
                      Copy prompt
                    </Button>
                    {doc.target === "tree" && (
                      <Button
                        size="sm"
                        disabled={busy || !output.trim()}
                        onClick={() =>
                          void action(
                            () =>
                              root.client.discussionSessions.sendReviewFeedback({
                                parentSessionId: doc.parentId,
                                workingDirectory: doc.workspacePath,
                                threadId: doc.thread,
                                text: output,
                              }),
                            "Sent to parent session",
                          )
                        }
                      >
                        Send to Parent session
                      </Button>
                    )}
                  </div>
                  <p role="status">{notice}</p>
                </>
              ) : file ? (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-xs text-muted-foreground">
                        {file.key.split("/").slice(0, -1).join(" / ") || "Project root"}
                      </p>
                      <h1 className="font-mono text-lg font-semibold">
                        {file.path.split("/").at(-1)}
                      </h1>
                      <p className="text-xs text-muted-foreground">
                        {fileStatus[file.status]} · {file.branch}
                      </p>
                    </div>
                    <div className="flex gap-2 text-xs">
                      <SegmentedControlGroup size="sm" aria-label="File view">
                        {["Summary", file.status === "E" ? "Source" : "Diff"].map((label, i) => (
                          <SegmentedControlButton
                            key={label}
                            active={raw === Boolean(i)}
                            size="sm"
                            onClick={() => setRaw(Boolean(i))}
                          >
                            {label}
                          </SegmentedControlButton>
                        ))}
                      </SegmentedControlGroup>
                    </div>
                  </div>
                  {raw ? (
                    file.status === "E" || !file.diff ? (
                      <pre className="overflow-auto text-xs">{file.diff || file.note}</pre>
                    ) : (
                      <DiffView diff={file.diff} filePath={file.path} />
                    )
                  ) : (
                    <>
                      <p>
                        {file.rationale && <>{file.rationale}. </>}
                        {file.note ||
                          `${fileStatus[file.status]} ${file.symbols.length} named declaration${file.symbols.length === 1 ? "" : "s"} in ${file.path.split("/").at(-1)}.`}
                      </p>
                      {Array.from(
                        Map.groupBy(file.symbols, (s) => s.group),
                        ([group, symbols]) => (
                          <section key={group}>
                            <h2 className="border-b border-border pb-2 font-medium">{group}</h2>
                            {symbols.map((s) => (
                              <details
                                id={`review-symbol-${s.name}`}
                                data-review-symbol={s.name}
                                key={`${file.key}:${s.name}`}
                                className="border-b border-border py-3"
                              >
                                <summary className="cursor-pointer font-mono text-xs">
                                  {s.before ? (s.after ? "~" : "−") : "+"} {s.kind} <b>{s.name}</b>
                                  <span className="mt-1 block pl-4 font-sans text-muted-foreground">
                                    {s.summary}
                                  </span>
                                </summary>
                                <div className="mt-2">
                                  <DiffView
                                    diff={changedLines(s.before, s.after).join("\n")}
                                    filePath={file.path}
                                    label={s.name}
                                    headerClassName="hidden"
                                  />
                                </div>
                              </details>
                            ))}
                          </section>
                        ),
                      )}
                    </>
                  )}
                  <footer className="flex justify-between border-t border-border pt-4 text-xs">
                    <button onClick={() => go(doc.files[index - 1])}>
                      ← {index ? "Previous file" : "Overview"}
                    </button>
                    <button
                      onClick={() =>
                        index + 1 < doc.files.length ? go(doc.files[index + 1]) : setComplete(true)
                      }
                    >
                      {index + 1 < doc.files.length ? "Next file →" : "Complete review →"}
                    </button>
                  </footer>
                </>
              ) : (
                <>
                  <h1 className="text-xl font-semibold">{doc.subjects[0] ?? "Review overview"}</h1>
                  <p>
                    {doc.files.length} changed files across {groups.size} directories.
                    {doc.subjects[1] &&
                      ` Also in this change: ${doc.subjects.slice(1, 4).join("; ")}.`}
                  </p>
                  {doc.notes.map((n) => (
                    <p key={n}>{n}</p>
                  ))}
                  {contracts.length > 0 && (
                    <aside className="border-l-2 border-warning pl-3">
                      <strong>Worth checking:</strong> signatures or declarations changed in{" "}
                      {contracts.slice(0, 5).map((f) => (
                        <button key={f.key} className={link + " mr-2"} onClick={() => go(f)}>
                          {f.path.split("/").at(-1)}
                        </button>
                      ))}
                    </aside>
                  )}
                  <h2 className="font-semibold">Where it slots in</h2>
                  <ReviewArchitecture files={allFiles} select={go} />
                </>
              )}
            </div>
          </main>
          <aside
            className="flex w-[30%] min-w-64 shrink-0 flex-col border-l border-border bg-sidebar/30"
            onClickCapture={(e) => {
              if (!(e.target instanceof Element)) return;
              const href = e.target.closest("a")?.getAttribute("href");
              if (!href?.startsWith("#review/")) return;
              const ref = href.slice(8);
              const f = allFiles.find((f) => ref === f.key || ref.startsWith(f.key + "#"));
              const symbol = f && ref.slice(f.key.length + 1);
              if (f) {
                e.preventDefault();
                e.stopPropagation();
                go(f);
                if (symbol)
                  requestAnimationFrame(() => {
                    const detail = document.getElementById(`review-symbol-${symbol}`);
                    if (detail instanceof HTMLDetailsElement) {
                      detail.open = true;
                      detail.scrollIntoView({ block: "center" });
                    }
                  });
              }
            }}
          >
            <header className="flex justify-between border-b border-border p-3 text-xs">
              <strong>Review Chat</strong>
              <span className="text-muted-foreground">Read-only</span>
            </header>
            <div className="min-h-0 flex-1">
              {chat ? <NestedChat store={chat} /> : <p className="p-4">Opening Review Chat…</p>}
            </div>
          </aside>
        </div>
      </section>
    </DialogBackdrop>
  );
});
