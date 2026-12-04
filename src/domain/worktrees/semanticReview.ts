import { posix } from "node:path";
import { createHash } from "node:crypto";
import { Effect, FileSystem } from "effect";
import { Git } from "../../services/git/Git";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import { parseNumstat } from "../../services/git/git-numstat";
import { semanticOutline } from "../../services/git/semantic-outline";
import type {
  SemanticReviewFile,
  SemanticReviewSnapshot,
} from "../../contracts/reviews/semantic-review";

export function reviewRevision(inputs: readonly unknown[]): string {
  return "v1:" + createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
}

/** Inspect immutable commits only. Restrict paths to the selected project, including subdirectory projects. */
export const inspect = Effect.fn("SemanticReview.inspect")(function* (input: {
  workspacePath: string;
  base: string;
  tip: string;
  branchBase?: boolean;
  children?: readonly { base: string; tip: string }[];
}) {
  const error = (message: string) =>
    new ManagedWorktreeError({ operation: "semanticReview", message });
  if (!(yield* (yield* ProjectAccess).isAllowed(input.workspacePath)))
    return yield* error("Project path was not selected by the user");
  const git = yield* Git;
  let repositoryArgs: string[] = [];
  const run = (args: string[]) =>
    git
      .run(input.workspacePath, [...repositoryArgs, ...args])
      .pipe(Effect.mapError((e) => error(e.message)));
  let base = (yield* run([
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${input.base}^{commit}`,
  ])).trim();
  let tip = (yield* run([
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${input.tip}^{commit}`,
  ])).trim();
  if (input.branchBase) base = (yield* run(["merge-base", base, tip])).trim();
  const sources = [{ base, tip }, ...(input.children ?? [])];
  if (input.children?.length) {
    // Compute the combined result without touching the real repository's objects, refs, index or checkout.
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs
      .makeTempDirectoryScoped({ prefix: "cake-semantic-review-" })
      .pipe(Effect.mapError((e) => error(e.message)));
    const objects = (yield* run([
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "objects",
    ])).trim();
    const root = (yield* run(["rev-parse", "--show-toplevel"])).trim();
    const format = (yield* run(["rev-parse", "--show-object-format"])).trim();
    yield* run(["init", "--bare", "--template=", "--object-format=" + format, dir]);
    yield* fs
      .writeFileString(dir + "/objects/info/alternates", objects + "\n")
      .pipe(Effect.mapError((e) => error(e.message)));
    repositoryArgs = ["--git-dir=" + dir, "--work-tree=" + root];
    for (const child of input.children) {
      if (![child.base, child.tip].every((ref) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref)))
        return yield* error("Invalid child comparison revision");
      // Respect a parent's subsequent edits to work already incorporated into its ancestry.
      if ((yield* run(["merge-base", tip, child.tip])).trim() === child.tip) continue;
      const tree = (yield* run([
        "merge-tree",
        "--write-tree",
        "--merge-base=" + child.base,
        tip,
        child.tip,
      ]).pipe(
        Effect.mapError(() =>
          error(
            "The session contributions overlap and cannot be combined cleanly. Review the individual branches.",
          ),
        ),
      )).trim();
      tip = (yield* run([
        "-c",
        "user.name=Cake",
        "-c",
        "user.email=review@cake.local",
        "-c",
        "commit.gpgSign=false",
        "commit-tree",
        tree,
        "-p",
        tip,
        "-p",
        child.tip,
        "-m",
        "Review snapshot",
      ])).trim();
    }
  }
  const range = [base, tip];
  const diff = [
    "--literal-pathspecs",
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--relative",
  ];
  const raw = yield* run([...diff, "--raw", "--numstat", "-z", "--no-abbrev", ...range, "--", "."]);
  const rows = raw.split("\0");
  const statuses = new Map<string, string[]>();
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]?.startsWith(":")) statuses.set(rows[i + 1]!, rows[i++]!.slice(1).split(" "));
  }
  const stats = parseNumstat(raw);
  let budget = 2_000_000;
  const files = yield* Effect.forEach(
    stats,
    Effect.fnUntraced(function* (file) {
      const meta = statuses.get(file.path)!;
      const status = meta[4] === "A" ? "A" : meta[4] === "D" ? "D" : "M";
      const rationale = (yield* Effect.forEach(sources, (s) =>
        run([
          "--literal-pathspecs",
          "log",
          "-1",
          "--format=%s",
          `${s.base}..${s.tip}`,
          "--",
          file.path,
        ]),
      ))
        .map((s) => s.trim())
        .filter(Boolean)
        .join("; ");
      const empty = { ...file, rationale, status, symbols: [], imports: [], diff: "" } as const;
      if (file.additions === null)
        return { ...empty, note: "Binary file. No text diff available." };
      if (meta[0] === "160000" || meta[1] === "160000")
        return {
          ...empty,
          note: "Submodule revision changed.",
          diff: yield* run([...diff, ...range, "--", file.path]),
        };
      const blobs = meta.slice(2, 4);
      const sizes = yield* Effect.forEach(blobs, (oid) =>
        /^0+$/.test(oid)
          ? Effect.succeed(0)
          : run(["cat-file", "-s", oid]).pipe(Effect.map(Number)),
      );
      const cost = sizes.reduce((a, b) => a + b, 0);
      if (cost > 200_000 || cost > budget)
        return { ...empty, note: "File exceeds the inline review size limit." };
      budget -= cost;
      const [before = "", after = ""] = yield* Effect.forEach(blobs, (oid) =>
        /^0+$/.test(oid) ? Effect.succeed("") : run(["cat-file", "blob", oid]),
      );
      return {
        ...empty,
        ...semanticOutline(file.path, before, after),
        diff: yield* run([...diff, ...range, "--", file.path]),
      } satisfies SemanticReviewFile;
    }),
  );
  const subjects = [
    ...new Set(
      (yield* Effect.forEach(sources, (s) =>
        run(["log", "-20", "--format=%s", `${s.base}..${s.tip}`, "--", "."]),
      )).flatMap((s) => s.trim().split("\n").filter(Boolean)),
    ),
  ];
  // Resolve direct, project-local imports at the same immutable revision. Never read a working-tree path.
  const related: SemanticReviewFile[] = [];
  const changed = new Set(files.map((f) => f.path));
  const candidates = new Set<string>();
  for (const file of files)
    for (const specifier of file.imports) {
      if (!specifier.startsWith(".")) continue;
      const stem = posix.join(posix.dirname(file.path), specifier).replace(/\.js$/, "");
      if (stem === ".." || stem.startsWith("../")) continue;
      for (const p of [stem, stem + ".ts", stem + ".tsx", stem + "/index.ts", stem + "/index.tsx"])
        if (!changed.has(p) && candidates.size < 1000) candidates.add(p);
    }
  if (candidates.size) {
    const rows = (yield* run([
      "--literal-pathspecs",
      "ls-tree",
      "-l",
      "-z",
      tip,
      "--",
      ...candidates,
    ])).split("\0");
    for (const row of rows) {
      const m = /^100(?:644|755) blob ([0-9a-f]+)\s+(\d+)\t([\s\S]+)$/.exec(row);
      if (!m || related.length >= 40) continue;
      const path = m[3]!;
      if (!candidates.has(path)) continue;
      const size = Number(m[2]);
      const source = size <= 60000 ? yield* run(["cat-file", "blob", m[1]!]) : "";
      related.push({
        path,
        status: "E",
        additions: 0,
        deletions: 0,
        symbols: [],
        imports: [],
        diff: source.includes("\0") ? "" : source,
        rationale: "",
        note:
          size > 60000
            ? "Existing dependency exceeds the source preview limit."
            : "Imported by the change; this file was not modified.",
      });
    }
  }
  // Use the ordered, real contribution ranges, not the synthetic merge commit
  // (its timestamp can differ each time). Working-tree edits aren't reviewed.
  const revision = reviewRevision([
    input.workspacePath,
    input.branchBase ? input.base : null,
    sources,
  ]);
  return { revision, base, tip, subjects, files, related } satisfies SemanticReviewSnapshot;
}, Effect.scoped);
