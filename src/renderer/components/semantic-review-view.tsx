import { NavItem } from "./ui/nav-item";
import { Callout } from "./ui/callout";
import { MetaList } from "./ui/meta-list";
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { useFormRecording, type FormRecording } from "./form-recording";
import { NestedChat } from "./nested-chat";
import { WorkspaceChatLayout } from "./workspace-chat-layout";
import { Textarea } from "./ui/textarea";
import { SegmentedControlButton, SegmentedControlGroup } from "./ui/segmented-control";
import { DiffView } from "./ai-elements/diff-view";
import { Button } from "./ui/button";
import { DialogBackdrop } from "./ui/dialog";
import { ArrowLeftIcon } from "./ui/icons";
import { LoadingState } from "./ui/loading-state";
import { Skeleton } from "./ui/skeleton";
import type { SemanticReviewSurfaceState } from "../stores/SemanticReviewStore";
import { cn } from "../lib/utils";
import { isMacPlatform, nativeWindowControlsInset } from "../lib/platform";
import { ReviewChangeFlow } from "./review-change-flow";
import { reviewChangeFlow, type ReviewFile, type ReviewDocument } from "../lib/semantic-review";
import { describeError } from "../lib/error-details";
import {
  reviewOutputLimit,
  reviewPathLimit,
  reviewSymbolLimit,
  type ReviewChatContext,
} from "../../contracts/reviews/review-chat-context";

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
          <NavItem
            key={name}
            data-tooltip={rows[0]!.key}
            label={<code>{name}</code>}
            active={selected === rows[0]!.key}
            trailing={
              <span
                className="text-muted-foreground"
                data-tooltip={fileStatus[rows[0]!.status]}
                aria-label={fileStatus[rows[0]!.status]}
              >
                {rows[0]!.status}
              </span>
            }
            onClick={() => select(rows[0]!)}
          />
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
const fileStatus = { A: "Added", M: "Modified", D: "Deleted" };
export const SemanticReviewView = observer(function SemanticReviewView({
  state,
}: {
  state: SemanticReviewSurfaceState;
}) {
  const root = useStore(RootStore);
  const review = root.semanticReviewStore;
  const doc = state.kind === "ready" ? state.document : undefined;
  const checkingRevision = state.kind === "ready" && state.checkingRevision;
  const dialog = useRef<HTMLDivElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  // A hydrated Review Chat can autofocus during mount, before our layout effect.
  const [opener] = useState(() => document.activeElement);
  const navigated = useRef(false);
  const [returning, setReturning] = useState(false);
  const [backError, setBackError] = useState("");
  const [complete, setComplete] = useState(false);
  const fullscreen = root.fullscreenSurfaceStore;
  const surfaceId = `semantic-review:${state.id}`;
  const { close } = review;
  const recording = useFormRecording();
  const requestClose = () => recording.leave(close);
  const closeRequest = useRef(requestClose);
  closeRequest.current = requestClose;
  const nativeWindowControls = isMacPlatform && !root.props.browserHost;
  useLayoutEffect(() => {
    if (!dialog.current) return;
    const release = fullscreen.open(surfaceId, dialog.current, () => closeRequest.current());
    // The dialog and its popovers portal outside the workspace root.
    const app = document.getElementById("root");
    const wasInert = app?.inert ?? false;
    if (app) app.inert = true;
    backButton.current?.focus({ preventScroll: true });
    return () => {
      release();
      if (app) app.inert = wasInert;
      if (!navigated.current && opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
      if (navigated.current || document.activeElement !== opener || opener === document.body)
        root.workspaceSession?.conversationSessionStore.composerStore.draftStore.requestFocus();
    };
  }, [fullscreen, root, surfaceId, opener]);
  useLayoutEffect(() => {
    // The Review Chat composer mounts after the skeleton and can take focus.
    if (state.kind === "ready") backButton.current?.focus({ preventScroll: true });
  }, [state.kind]);

  async function back() {
    if (returning) return;
    if (
      !doc ||
      checkingRevision ||
      (root.appShellStore.surface === "workbench" &&
        root.appShellStore.activeConversation?.sessionId === doc.parentId)
    ) {
      close();
      return;
    }

    setReturning(true);
    setBackError("");
    navigated.current = true;
    try {
      if (!(await root.navigationStore.openSession(doc.parentId)))
        throw new Error("Could not return to the Project Session.");
      if (dialog.current) close();
    } catch (error) {
      navigated.current = false;
      setBackError(describeError(error).message);
    } finally {
      setReturning(false);
    }
  }

  function setCompletion(next: boolean) {
    // "Complete review" opens the existing output workflow. Evict only the
    // in-memory preparation; the editor and its saved Review Chat stay open.
    recording.submit(() => {
      if (next && !review.complete(state.id)) return;
      setComplete(next);
    });
  }

  const stats = doc?.files.reduce(
    (s, f) => [s[0]! + (f.additions ?? 0), s[1]! + (f.deletions ?? 0)],
    [0, 0],
  );
  return (
    <DialogBackdrop
      ref={dialog}
      aria-label="Semantic review"
      className="block p-0 motion-safe:animate-none phone:p-0"
      onClose={requestClose}
    >
      <section className="safe-x flex h-full min-h-0 w-full flex-col bg-background pt-(--safe-top) text-foreground">
        <header
          className={cn(
            "flex h-12 min-w-0 shrink-0 items-center gap-3 border-b border-border bg-sidebar px-4 text-xs max-[480px]:gap-1.5 max-[480px]:px-2",
            nativeWindowControls && [
              nativeWindowControlsInset,
              "h-title-bar pl-[max(1rem,var(--window-controls-width))] [app-region:drag]",
            ],
          )}
        >
          <Button
            ref={backButton}
            size="sm"
            variant="outline"
            aria-label="Back to Project Session"
            aria-disabled={returning || undefined}
            className="shrink-0 [app-region:no-drag]"
            onClick={() => recording.leave(() => void back())}
          >
            <ArrowLeftIcon /> Back
          </Button>
          <strong className="shrink-0">{doc ? "Review" : "Review branch"}</strong>
          {doc && stats && (
            <>
              <span aria-hidden="true">/</span>
              <span className="min-w-0 flex-1 truncate" data-tooltip={doc.title}>
                {doc.title}
              </span>
              <span className="flex shrink-0 items-baseline gap-2 whitespace-nowrap max-[480px]:hidden">
                {doc.files.length} {doc.files.length === 1 ? "file" : "files"}{" "}
                <span className="text-success">+{stats[0]}</span>{" "}
                <span className="text-destructive">−{stats[1]}</span>
              </span>
              <Button
                size="sm"
                className="shrink-0 [app-region:no-drag]"
                disabled={checkingRevision}
                onClick={() => setCompletion(!complete)}
              >
                {complete ? "Back to review" : "Complete review"}
              </Button>
            </>
          )}
        </header>
        {backError && (
          <p role="alert" className="px-4 py-2 text-xs text-destructive">
            {backError}
          </p>
        )}
        {checkingRevision && (
          <span className="sr-only" role="status">
            Checking branch revision
          </span>
        )}
        {state.kind === "ready" ? (
          <SemanticReviewContent
            doc={state.document}
            complete={complete}
            setComplete={setCompletion}
            recording={recording}
            checkingRevision={checkingRevision}
          />
        ) : state.kind === "loading" ? (
          <ReviewSkeleton />
        ) : (
          <section className="mx-auto w-full max-w-3xl space-y-3 px-6 py-8">
            <h1 className="text-lg font-semibold">Could not open branch review</h1>
            <p role="alert" className="text-sm text-muted-foreground">
              {state.message}
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void review.open(state.sessionId).catch(() => undefined)}
            >
              Try again
            </Button>
          </section>
        )}
      </section>
      {recording.confirmation}
    </DialogBackdrop>
  );
});

function ReviewSkeleton() {
  return (
    <div className="flex min-h-0 flex-1">
      <div
        aria-hidden="true"
        className="hidden w-[18vw] shrink-0 space-y-4 border-r border-border bg-sidebar/70 p-4 sm:block"
      >
        <Skeleton className="mb-8 w-1/2" />
        <Skeleton className="w-3/4" />
        <Skeleton className="w-2/3" />
        <Skeleton className="w-4/5" />
      </div>
      <div className="min-w-0 flex-1 px-[4%] py-8">
        <div className="mx-auto max-w-3xl space-y-5">
          <LoadingState label="Preparing branch review" />
          <div aria-hidden="true" className="space-y-3">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="w-full" />
            <Skeleton className="w-4/5" />
          </div>
        </div>
      </div>
      <div
        aria-hidden="true"
        className="hidden w-80 shrink-0 flex-col gap-4 border-l border-border bg-sidebar/70 p-4 xl:flex"
      >
        <Skeleton className="w-1/2" />
        <Skeleton className="w-3/4" />
        <Skeleton className="mt-auto h-14 w-full" />
      </div>
    </div>
  );
}

const SemanticReviewContent = observer(function SemanticReviewContent({
  doc,
  complete,
  setComplete,
  recording,
  checkingRevision,
}: {
  doc: ReviewDocument;
  complete: boolean;
  setComplete(next: boolean): void;
  recording: FormRecording;
  checkingRevision: boolean;
}) {
  const root = useStore(RootStore);
  const session = root.reviewsStore.discussionSession(doc.thread);
  const chat = session?.chatStore;
  const [index, setIndex] = useState(-1),
    [raw, setRaw] = useState(false),
    [editor, setEditor] = useState<{ output: string; edited: boolean; suggestion?: string }>({
      output: "",
      edited: false,
    }),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [chatWidth, setChatWidth] = useState(320);
  const { output, suggestion } = editor;
  const latestOutput = useRef(output);
  latestOutput.current = output;
  const file = doc.files[index];
  const flow =
    !complete && !file && doc.flowLinks.length
      ? reviewChangeFlow(chat?.parts ?? [], doc.files, doc.flowLinks)
      : undefined;
  const main = useRef<HTMLDivElement>(null);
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
    setIndex(f ? doc.files.indexOf(f) : -1);
  }
  function openEvidence(file: ReviewFile, symbol: string, focus = false) {
    go(file);
    if (!symbol || !file.symbols.some((entry) => entry.name === symbol)) return;
    requestAnimationFrame(() => {
      const detail = document.getElementById(`review-symbol-${symbol}`);
      if (detail instanceof HTMLDetailsElement && main.current?.contains(detail)) {
        detail.open = true;
        if (focus) detail.querySelector("summary")?.focus({ preventScroll: true });
        detail.scrollIntoView({ block: "center" });
      }
    });
  }
  function followReviewLink(e: MouseEvent) {
    if (!(e.target instanceof Element)) return;
    const href = e.target.closest("a")?.getAttribute("href");
    if (!href?.startsWith("#review/")) return;
    const ref = href.slice(8);
    const file = doc.files.find((f) => ref === f.key || ref.startsWith(f.key + "#"));
    if (!file) return;
    e.preventDefault();
    e.stopPropagation();
    openEvidence(file, ref.slice(file.key.length + 1));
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
  const contracts = doc.files.filter((f) =>
    f.symbols.some((s) => s.group === "Removed" || s.group === "Modified function signatures"),
  );
  const workspace = (
    <div className="flex h-full min-h-0">
      {!complete && (
        <nav
          aria-label="Changed files"
          className="w-[18vw] max-w-[35%] shrink-0 overflow-auto border-r border-border bg-sidebar/70 p-3 text-xs"
        >
          <NavItem className="mb-3" label="Overview" active={!file} onClick={() => go(undefined)} />
          <p className="mb-2 text-muted-foreground">Changed files</p>
          <Tree files={doc.files} select={go} selected={file?.key} />
        </nav>
      )}
      <div ref={main} className="min-w-0 flex-1 overflow-y-auto px-[4%] py-8 pb-safe-8 text-sm">
        <div className="mx-auto max-w-3xl space-y-5">
          {complete ? (
            <>
              <h1 className="text-lg font-semibold">
                What do you want to say to complete this review?
              </h1>
              <div className="flex items-center justify-between">
                <label htmlFor="review-output">Review output prompt</label>
                <Button
                  variant="link"
                  size="inline"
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
                </Button>
              </div>
              <Textarea
                dictation
                data-dictation-submission-owner={recording.owner}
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
                  disabled={busy || (!output.trim() && !recording.active)}
                  onClick={() =>
                    recording.submit(
                      () =>
                        void action(
                          () => navigator.clipboard.writeText(latestOutput.current),
                          "Copied",
                        ),
                    )
                  }
                >
                  Copy prompt
                </Button>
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
                  <h1 className="font-mono text-lg font-semibold">{file.path.split("/").at(-1)}</h1>
                  <p className="text-xs text-muted-foreground">
                    <MetaList items={[fileStatus[file.status], file.branch]} />
                  </p>
                </div>
                <div className="flex gap-2 text-xs">
                  <SegmentedControlGroup size="sm" aria-label="File view">
                    {["Summary", "Diff"].map((label, i) => (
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
                !file.diff ? (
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
                        {(group === "Changed implementations" ||
                          group === "Modified function signatures") && (
                          <h2 className="text-xs font-medium text-muted-foreground">{group}</h2>
                        )}
                        <div className="divide-y divide-hairline">
                          {symbols.map((s) => (
                            <details
                              id={`review-symbol-${s.name}`}
                              data-review-symbol={s.name}
                              key={`${file.key}:${s.name}`}
                              className="py-3"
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
                        </div>
                      </section>
                    ),
                  )}
                </>
              )}
              <footer className="flex justify-between border-t border-border pt-4">
                <Button variant="outline" size="sm" onClick={() => go(doc.files[index - 1])}>
                  <ArrowLeftIcon /> {index ? "Previous file" : "Overview"}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    index + 1 < doc.files.length ? go(doc.files[index + 1]) : setComplete(true)
                  }
                >
                  {index + 1 < doc.files.length ? "Next file" : "Complete review"}
                </Button>
              </footer>
            </>
          ) : (
            <>
              <h1 className="text-xl font-semibold">{doc.subjects[0] ?? "Review overview"}</h1>
              {flow && (
                <ReviewChangeFlow
                  step={flow.step}
                  open={(file, symbol) => openEvidence(file, symbol, true)}
                />
              )}
              {doc.subjects[1] && (
                <p>Also in this change: {doc.subjects.slice(1, 4).join("; ")}.</p>
              )}
              {!flow && contracts.length > 0 && (
                <Callout variant="warning">
                  <p>
                    <strong>Worth checking:</strong> signatures or declarations changed in{" "}
                    {contracts.slice(0, 5).map((f) => (
                      <Button
                        key={f.key}
                        variant="link"
                        size="inline"
                        className="mr-2"
                        onClick={() => go(f)}
                      >
                        {f.path.split("/").at(-1)}
                      </Button>
                    ))}
                  </p>
                </Callout>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
  return (
    <div className="min-h-0 flex-1" inert={checkingRevision}>
      <WorkspaceChatLayout
        workspace={workspace}
        workspaceLabel="Review changes"
        chatSidebarVisible
        dedicatedChatSidebar={{ label: "Review Chat", minWorkspaceWidth: 480 }}
        chatSidebarWidth={chatWidth}
        onChatSidebarWidthChange={setChatWidth}
        chatSidebar={
          <div className="min-h-0 flex-1" onClickCapture={followReviewLink}>
            {chat ? (
              <NestedChat
                store={chat}
                parentBehavior={
                  flow
                    ? {
                        assistantDisplayText: (partId) =>
                          partId === flow.openingPartId
                            ? flow.commentary || "Change flow shown in Overview."
                            : undefined,
                      }
                    : undefined
                }
              />
            ) : (
              <p role="status" className="p-4">
                Opening Review Chat…
              </p>
            )}
          </div>
        }
      />
    </div>
  );
});
