import { useEffect, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { NestedChat } from "./nested-chat";
import { Button } from "./ui/button";
import { DialogBackdrop } from "./ui/dialog";
import { relativeDependency, type ReviewFile, type ReviewDocument } from "../lib/semantic-review";
import { describeError } from "../lib/error-details";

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
function Patch({ lines }: { lines: string[] }) {
  return (
    <pre className="overflow-auto rounded-md border border-border bg-muted/25 py-2 text-xs leading-5">
      {lines.map((l, i) => (
        <div
          key={i}
          className={
            l.startsWith("+")
              ? "bg-success/10 px-3 text-success"
              : l.startsWith("-")
                ? "bg-destructive/10 px-3 text-destructive"
                : "px-3"
          }
        >
          {l || " "}
        </div>
      ))}
    </pre>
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
  doc,
  onClose,
}: {
  doc: ReviewDocument;
  onClose(): void;
}) {
  const root = useStore(RootStore);
  const chat = root.reviewsStore.chatStore(doc.thread);
  const [index, setIndex] = useState(-1),
    [raw, setRaw] = useState(false),
    [complete, setComplete] = useState(false),
    [output, setOutput] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const file = doc.files[index];
  function go(f: ReviewFile | undefined) {
    setComplete(false);
    setRaw(false);
    setIndex(f ? doc.files.indexOf(f) : -1);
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
    if (draft !== undefined) setOutput(draft);
  }, [draft, latest?.id]);
  async function action(fn: () => Promise<unknown>, ok: string) {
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
  const ask = (f: ReviewFile) => chat?.setDraft(`About ${f.key}: ${chat.draft}`);
  return (
    <DialogBackdrop aria-label="Semantic review" className="p-0" onClose={onClose}>
      <section className="flex h-full min-h-0 w-full flex-col bg-background text-foreground">
        <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border bg-sidebar px-4 text-xs">
          <button aria-label="Close review" onClick={onClose}>
            ×
          </button>
          <strong>Review</strong>
          <span>/</span>
          <span className="min-w-0 flex-1 truncate">{doc.title}</span>
          <span>
            {doc.files.length} files · <span className="text-success">+{stats[0]}</span>{" "}
            <span className="text-destructive">−{stats[1]}</span>
          </span>
          <Button size="sm" onClick={() => setComplete(!complete)}>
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
          <main className="min-w-0 flex-1 overflow-y-auto px-[4%] py-8 text-sm">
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
                  <textarea
                    id="review-output"
                    className="min-h-[45vh] w-full resize-y rounded-md border border-border bg-muted/25 p-4 leading-relaxed"
                    value={output}
                    onChange={(e) => setOutput(e.target.value)}
                    placeholder="Write your review prompt…"
                  />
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
                              root.client.sessionChats.prompt({
                                sessionId: doc.parentId,
                                text: output,
                                attachments: [],
                                renderUserMessageAsMarkdown: false,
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
                      {["Summary", "Diff"].map((x, i) => (
                        <button
                          key={x}
                          aria-pressed={raw === !!i}
                          className="rounded border border-border px-2 py-1 aria-pressed:bg-muted"
                          onClick={() => setRaw(!!i)}
                        >
                          {x}
                        </button>
                      ))}
                      <button className={link} disabled={!chat} onClick={() => ask(file)}>
                        Ask in chat
                      </button>
                    </div>
                  </div>
                  {raw ? (
                    <Patch lines={(file.diff || file.note).split("\n")} />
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
                                  <Patch lines={changedLines(s.before, s.after)} />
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
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-3 rounded-lg border border-border p-4">
                    {Array.from(groups, ([group, rows]) => (
                      <section key={group} className="space-y-2">
                        <h3 className="text-xs font-medium text-muted-foreground">{group}</h3>
                        {rows.map((f) => (
                          <div key={f.key}>
                            <button
                              className={
                                "w-full truncate rounded-md border p-2 text-left text-xs " +
                                (f.status === "A"
                                  ? "border-primary bg-accent/40"
                                  : "border-dashed border-border bg-muted/40")
                              }
                              title={f.key}
                              onClick={() => go(f)}
                            >
                              {f.path.split("/").at(-1)}
                            </button>
                            {f.imports
                              .map((i) => relativeDependency(f, i, doc.files))
                              .filter((d) => !!d)
                              .slice(0, 4)
                              .map((d) => (
                                <button
                                  key={d.key}
                                  className={link + " block truncate text-xs"}
                                  onClick={() => go(d)}
                                >
                                  ↳ {d.path.split("/").at(-1)}
                                </button>
                              ))}
                          </div>
                        ))}
                      </section>
                    ))}
                  </div>
                </>
              )}
            </div>
          </main>
          <aside
            className="flex w-[30%] min-w-64 shrink-0 flex-col border-l border-border bg-sidebar/30"
            onClickCapture={(e) => {
              const href = (e.target as Element).closest("a")?.getAttribute("href");
              if (!href?.startsWith("#review/")) return;
              const ref = href.slice(8);
              const f = doc.files.find((f) => ref === f.key || ref.startsWith(f.key + "#"));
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
              {chat ? (
                <NestedChat
                  store={chat}
                  composerHeader={
                    chat.draft.startsWith("About ") && chat.draft.includes(": ") ? (
                      <button
                        className="px-3 text-xs text-muted-foreground"
                        onClick={() =>
                          chat.setDraft(chat.draft.slice(chat.draft.indexOf(": ") + 2))
                        }
                      >
                        {chat.draft.split(": ")[0]} ×
                      </button>
                    ) : undefined
                  }
                />
              ) : (
                <p className="p-4">Opening Review Chat…</p>
              )}
            </div>
          </aside>
        </div>
      </section>
    </DialogBackdrop>
  );
});
