import { Clock, Effect, FileSystem, Path, Ref, Schedule } from "effect";
import type {
  MergePublication,
  WorktreeRecord,
} from "../../contracts/worktrees/managed-worktree-data";
import { Git } from "../git/Git";
import type { WorktreeStorageError } from "../storage/WorktreeStorage";
import type {
  CommandResult,
  MergeAuthorization,
  MergeCheckCommand,
  MergeCheckObserver,
  MergeCheckResult,
  ManagedWorktreesService,
} from "./ManagedWorktrees";
import { readCheckReport } from "./check-report";
import { checkStepsOf, REPORT_VARIABLE, type CheckPart } from "./check-steps";
import { checkFailureIn } from "./check-failure";
import { commandFailureMessage, crashSummary, readLogTail } from "./log-tail";
import { MergeCheckProcesses, type MergeCheckProcess } from "./MergeCheckProcesses";
import { matchesMerge, mergeCommitsIn } from "./merge-commit-changes";
import { WorktreeCommands, type WorktreeCommandRequest } from "./WorktreeCommands";
import { outstandingStats } from "./worktree-branch-diff";
import { closedRecord, type makeWorktreeLanding } from "./WorktreeLanding";
import type { makeWorktreeLandingQueue } from "./WorktreeLandingQueue";
import { internalError } from "./WorktreeRefused";
import type { WorktreeRepository } from "./WorktreeRepository";

const FAILURE_TAIL_BYTES = 512 * 1_024;
const OUTPUT_TAIL_BYTES = 16 * 1_024;
const FAILURE_NOTE = "failure";
const reportName = (position: number) => `report-${position + 1}`;
const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const cwdOf = (record: WorktreeRecord) => record.checkoutPath ?? record.worktreePath;
const named = (files: ReadonlyArray<string>) =>
  `${files.slice(0, 5).join(", ")}${files.length > 5 ? ` and ${files.length - 5} more` : ""}`;

/**
 * Git work of the merge queue. Branches are combined and checked in checkouts of their own; the
 * target checkout only ever fast-forwards to a commit that passed, and keeps the user's files.
 */
export const makeMergeBatches = Effect.fn("ManagedWorktrees.makeMergeBatches")(function* (
  repository: WorktreeRepository,
  recordsRef: Ref.Ref<ReadonlyArray<WorktreeRecord>>,
  mutateRecords: (
    change: (records: ReadonlyArray<WorktreeRecord>) => ReadonlyArray<WorktreeRecord>,
  ) => Effect.Effect<void, WorktreeStorageError>,
  publishRecord: (worktreePath: string) => Effect.Effect<void>,
  { withLandingCheckpoint }: Effect.Success<ReturnType<typeof makeWorktreeLanding>>,
  {
    acquireLanding,
    cancelLandingInternal,
  }: Effect.Success<ReturnType<typeof makeWorktreeLandingQueue>>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const commands = yield* WorktreeCommands;
  const processes = yield* MergeCheckProcesses;
  const { git, gitMutation, gitOptional } = repository;

  const find = Effect.fn("MergeBatches.find")(function* (worktreePath: string) {
    const record = (yield* Ref.get(recordsRef)).find((item) => item.worktreePath === worktreePath);
    return record ?? (yield* internalError(`Cake could not find the worktree ${worktreePath}`));
  });
  const commitOf = (cwd: string, ref: string) =>
    git(cwd, "rev-parse", "--verify", `${ref}^{commit}`).pipe(Effect.map((value) => value.trim()));
  const targetOf = Effect.fn("MergeBatches.targetOf")(function* (record: WorktreeRecord) {
    const root = yield* repository.repositoryRoot(record.projectPath);
    const branch = record.baseBranch;
    return { path: root, branch, commit: yield* commitOf(root, `refs/heads/${branch}`) };
  });
  const changedFiles = Effect.fn("MergeBatches.changedFiles")(function* (cwd: string) {
    const output = yield* git(
      cwd,
      "status",
      "--porcelain",
      "-z",
      "--no-renames",
      "--untracked-files=all",
    );
    return output
      .split("\0")
      .filter(Boolean)
      .map((entry) => ({ unstaged: entry[1] !== " ", file: entry.slice(3) }));
  });
  const stagedFiles = (cwd: string) =>
    git(cwd, "diff", "--cached", "--name-only", "--no-renames", "-z").pipe(
      Effect.map((output) => output.split("\0").filter(Boolean)),
    );
  /** Fails if Git cannot tell. `isAncestor` would say no, and Cake would undo a finished merge. */
  const contains = (cwd: string, target: string, commit: string) =>
    git(cwd, "rev-list", "--max-count=1", commit, `^${target}`).pipe(
      Effect.map((missing) => !missing.trim()),
    );
  const headBranch = (cwd: string) =>
    git(cwd, "rev-parse", "--abbrev-ref", "HEAD").pipe(Effect.map((value) => value.trim()));
  /** Whether a merge would move this branch, from this commit. One read, so both are of one moment. */
  const isReadyAt = (cwd: string, branch: string, commit: string) =>
    git(cwd, "rev-parse", "HEAD", "--abbrev-ref", "HEAD").pipe(
      Effect.map((output) => output.trim() === `${commit}\n${branch}`),
    );
  /** The index as `mode blob` by file, like the two sides of a change. */
  const indexEntries = Effect.fn("MergeBatches.indexEntries")(function* (cwd: string) {
    const entries = (yield* git(cwd, "ls-files", "--stage", "-z")).split("\0").filter(Boolean);
    return new Map(
      entries.map((entry) => {
        const tab = entry.indexOf("\t");
        return [entry.slice(tab + 1), entry.slice(0, tab).replace(/ 0$/, "")] as const;
      }),
    );
  });

  /** What changed from one commit to another. A side without the file is undefined. */
  const changesBetween = Effect.fn("MergeBatches.changesBetween")(function* (
    cwd: string,
    from: string,
    to: string,
  ) {
    const fields = (yield* git(cwd, "diff-tree", "-r", "-z", "--no-renames", from, to)).split("\0");
    const changes = [];
    for (let index = 0; index + 1 < fields.length; index += 2) {
      const [oldMode = "", mode = "", oldBlob = "", blob = "", status] = (fields[index] ?? "")
        .slice(1)
        .split(" ");
      changes.push({
        file: fields[index + 1] ?? "",
        before: status === "A" ? undefined : `${oldMode} ${oldBlob}`,
        after: status === "D" ? undefined : `${mode} ${blob}`,
      });
    }
    return changes;
  });

  /** Git's own folder of a checkout. It goes away together with the checkout. */
  const gitDirectory = (cwd: string) =>
    git(cwd, "rev-parse", "--absolute-git-dir").pipe(Effect.map((value) => value.trim()));
  /**
   * Files that setup left untracked, as patterns that `git clean` keeps. The first look decides,
   * also for a Cake that finds the checkout after a restart, because a check leaves files as well.
   */
  const setupFiles = Effect.fn("MergeBatches.setupFiles")(function* (cwd: string) {
    const list = path.join(yield* gitDirectory(cwd), "cake-setup-files");
    if (!(yield* fileSystem.exists(list))) {
      const untracked = yield* git(cwd, "ls-files", "-z", "--others", "--exclude-standard");
      yield* fileSystem.writeFileString(`${list}.new`, untracked);
      yield* fileSystem.rename(`${list}.new`, list);
    }
    return (yield* fileSystem.readFileString(list))
      .split("\0")
      .filter(Boolean)
      .flatMap((file) => ["-e", `/${file.replace(/[\\*?[\]!# ]/g, "\\$&")}`]);
  });
  /** Puts a batch checkout on a commit, without what an earlier check or branch left behind. */
  const checkOut = Effect.fn("MergeBatches.checkOut")(function* (cwd: string, commit: string) {
    const kept = yield* setupFiles(cwd);
    if (yield* repository.rebaseInProgress(cwd)) yield* gitMutation(cwd, "rebase", "--abort");
    yield* gitMutation(cwd, "reset", "--hard", "--quiet");
    yield* gitMutation(cwd, "clean", "-ffdq", ...kept);
    yield* gitMutation(cwd, "checkout", "--quiet", "--detach", commit);
  });
  /** Steps after the first one can need files that it made on this commit, so those stay. */
  const checkOutFor = Effect.fn("MergeBatches.checkOutFor")(function* (
    cwd: string,
    commit: string,
    parts: MergeCheckCommand["parts"],
  ) {
    const goesOn =
      parts?.every(({ step }) => step > 0) &&
      !(yield* repository.rebaseInProgress(cwd)) &&
      (yield* commitOf(cwd, "HEAD")) === commit;
    if (goesOn) yield* gitMutation(cwd, "reset", "--hard", "--quiet");
    else yield* checkOut(cwd, commit);
  });

  const replay = Effect.fn("MergeBatches.replay")(function* (
    batchPath: string,
    source: { readonly worktreePath: string; readonly commit: string },
    onto: string,
  ) {
    const cwd = cwdOf(yield* find(batchPath));
    const record = yield* withLandingCheckpoint(yield* find(source.worktreePath));
    const base = record.landedSourceCommit ?? onto;
    yield* checkOut(cwd, onto);
    // The user's Git preferences must not keep merge commits or move other branches.
    const result = yield* Effect.result(
      gitMutation(
        cwd,
        "-c",
        "rebase.rebaseMerges=false",
        "-c",
        "rebase.updateRefs=false",
        "-c",
        "rebase.autoStash=false",
        "rebase",
        // A commit that the target once had and took back is still this session's work.
        "--reapply-cherry-picks",
        "--onto",
        onto,
        base,
        source.commit,
      ),
    );
    if (result._tag === "Success") {
      const tip = yield* commitOf(cwd, "HEAD");
      const range = { source: source.commit, base, onto };
      // A replay that added nothing must prove that nothing was lost, too.
      const suspect = tip === onto || (yield* mergeCommitsIn(repository, cwd, range)).length > 0;
      return !suspect || (yield* matchesMerge(repository, cwd, range, tip)) ? { tip } : {};
    }
    if (!(yield* repository.rebaseInProgress(cwd))) return yield* Effect.fail(result.failure);
    return { conflicts: yield* repository.unmergedFiles(cwd) };
  });

  /** The repair is its own commit, never part of a session's source or receipt. */
  const repairBatch = Effect.fn("MergeBatches.repair")(function* (
    batchPath: string,
    onto: string,
    change: Parameters<ManagedWorktreesService["repairBatch"]>[2],
    message: string,
  ) {
    const record = yield* find(batchPath);
    const cwd = cwdOf(record);
    // Compared with anything else, the commit would also take back what the others changed.
    if ("commit" in change && !(yield* contains(cwd, change.commit, change.from)))
      return yield* internalError(`The repair ${change.commit} is not built on ${change.from}.`);
    const patch =
      "patch" in change
        ? change.patch
        : yield* git(
            cwd,
            "diff",
            "--binary",
            "--full-index",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            change.from,
            yield* commitOf(cwd, change.commit),
          );
    if (!patch.trim()) return yield* internalError("The repair changed nothing.");
    yield* checkOut(cwd, onto);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.makeTempFileScoped({ prefix: "cake-merge-repair-" });
        yield* fileSystem.writeFileString(file, patch.endsWith("\n") ? patch : patch + "\n");
        yield* gitMutation(cwd, "apply", "--cached", "--", file);
      }),
    );
    const tree = (yield* git(cwd, "write-tree")).trim();
    if (tree === (yield* git(cwd, "rev-parse", onto + "^{tree}")).trim())
      return yield* internalError("The repair changed nothing.");
    return (yield* gitMutation(cwd, "commit-tree", tree, "-p", onto, "-m", message)).trim();
  });
  const recordCombinedCommit = Effect.fn("MergeBatches.recordCombinedCommit")(function* (
    worktreePath: string,
    commit: string,
  ) {
    if ((yield* find(worktreePath)).combinedCommits?.includes(commit)) return;
    yield* mutateRecords((records) =>
      records.map((record) =>
        record.worktreePath === worktreePath
          ? { ...record, combinedCommits: [...(record.combinedCommits ?? []), commit] }
          : record,
      ),
    );
    yield* publishRecord(worktreePath);
  });
  const batchChanges = Effect.fn("MergeBatches.changes")(function* (
    batchPath: string,
    from: string,
    to: string,
  ) {
    const cwd = cwdOf(yield* find(batchPath));
    return (yield* git(cwd, "diff", "--stat=120,80,12", from, to, "--")).trim();
  });

  /** Undefined if Cake cannot take the command apart. */
  const chosenSteps = ({ script, parts }: MergeCheckCommand) => {
    const steps = checkStepsOf(script);
    return steps?.only(parts ?? steps.commands.map((_, step) => ({ step })));
  };
  const failed = Effect.fn("MergeBatches.failed")(function* (
    logPath: string,
    reason: Extract<MergeCheckResult, { passed: false }>["reason"],
    summary: string,
  ) {
    const message = yield* commandFailureMessage(fileSystem, { label: "check", summary, logPath });
    return { passed: false as const, reason, message, logPath };
  });

  const marksFileOf = (check: MergeCheckProcess) => path.join(check.directory, "steps");
  /** The commands after the first, by position, each with the second in which it started. */
  const marksOf = (check: MergeCheckProcess) =>
    fileSystem.readFileString(marksFileOf(check)).pipe(
      Effect.orElseSucceed(() => ""),
      Effect.map((text) =>
        text
          .split("\n")
          .slice(0, -1)
          .map((line) => line.split(" ").map(Number)),
      ),
    );
  /** The log of the command that started last. */
  const lastLogOf = (check: MergeCheckProcess) =>
    marksOf(check).pipe(
      Effect.map((marks) => check.stepLogs?.[marks.at(-1)?.[0] ?? 0] ?? check.logPath),
    );

  /** Reports the steps of a check until it has ended, and tells how it did. */
  const follow = Effect.fn("MergeBatches.follow")(function* (
    check: MergeCheckProcess,
    command: MergeCheckCommand,
    observer: MergeCheckObserver,
  ) {
    const marks = marksOf(check);
    let seen = 0;
    const look = Effect.gen(function* () {
      const started = (yield* marks).slice(seen);
      const now = yield* Clock.currentTimeMillis;
      for (const [position = 0, second = NaN] of started) {
        seen += 1;
        // The end of that second, so that no step seems to start before the one before it did.
        yield* observer.stepStarted(position, second ? Math.min(second * 1_000 + 999, now) : now);
      }
    });
    const reports = (check.stepLogs ?? [check.logPath]).map((_, position) => ({
      file: path.join(check.directory, reportName(position)),
      told: "",
    }));
    const readReports = Effect.gen(function* () {
      for (const [position, item] of reports.entries()) {
        const report = yield* readCheckReport(fileSystem, item.file);
        const content = JSON.stringify(report);
        if (!report || content === item.told) continue;
        item.told = content;
        yield* observer.reported(position, report);
      }
    });
    const end = yield* Effect.scoped(
      Effect.gen(function* () {
        yield* look.pipe(Effect.repeat(Schedule.spaced("500 millis")), Effect.forkScoped);
        yield* readReports.pipe(Effect.repeat(Schedule.spaced("1 second")), Effect.forkScoped);
        return yield* processes.awaitEnd(check, observer.whenUncertain);
      }),
    );
    yield* look;
    yield* readReports;
    if (!end) return undefined;
    const { endedAt, exitCode } = end;
    if (end.reason === "exit" && exitCode === 0) return { passed: true as const, endedAt };
    const logPath = yield* lastLogOf(check);
    const crash = crashSummary(exitCode);
    const [reason, summary] =
      end.reason === "timeout"
        ? (["timeout", "timed out and was stopped"] as const)
        : crash
          ? (["crash", crash] as const)
          : (["exit", `failed with exit code ${exitCode}`] as const);
    // A sleep makes tests and connections time out, so it can be the cause of any failure.
    const failure = yield* end.slept
      ? failed(logPath, "sleep", `${summary}, and the computer slept while it ran`)
      : failed(logPath, reason, summary);
    const output = yield* readLogTail(fileSystem, logPath, FAILURE_TAIL_BYTES).pipe(
      Effect.orElseSucceed(() => ({ text: "", truncated: false })),
    );
    // After a sleep it says nothing about the commit.
    const found = end.slept ? { slept: end.slept } : checkFailureIn(output.text, output.truncated);
    const started = yield* marks;
    // Naming a step that passed would search for the wrong failure, so a gap names none.
    const failedStep =
      (yield* repository.exists(marksFileOf(check))) &&
      started.every(([position], index) => position === index + 1)
        ? chosenSteps(command)?.steps[started.length]
        : undefined;
    const failureNote =
      command.failureNote === undefined
        ? undefined
        : yield* fileSystem
            .readFileString(path.join(check.directory, FAILURE_NOTE))
            .pipe(Effect.orElseSucceed(() => undefined));
    return {
      ...failure,
      endedAt,
      ...(end.reason === "exit" ? { exitCode } : null),
      ...found,
      ...(failedStep === undefined ? null : { failedStep }),
      ...(failureNote === undefined ? null : { failureNote }),
    };
  });

  const check = Effect.fn("MergeBatches.check")(function* (
    batchPath: string,
    commit: string,
    command: MergeCheckCommand,
    observer: MergeCheckObserver,
  ) {
    const record = yield* find(batchPath);
    if (!command.checkedOut) yield* checkOutFor(cwdOf(record), commit, command.parts);
    const chosen = chosenSteps(command);
    const id = crypto.randomUUID();
    const directory = path.join(yield* gitDirectory(cwdOf(record)), `cake-check-${id}`);
    yield* fileSystem.makeDirectory(directory);
    yield* fileSystem.writeFileString(path.join(directory, "steps"), "");
    const logs = processes.logPaths(command.batchId, command.runId, chosen?.commands.length ?? 1);
    const reports = logs.map((_, position) => path.join(directory, reportName(position)));
    const note = path.join(directory, FAILURE_NOTE);
    if (command.failureNote !== undefined)
      yield* fileSystem.writeFileString(note, command.failureNote);
    yield* observer.started(logs, chosen?.commands);
    const started = yield* processes
      .start({
        script:
          chosen?.marked(path.join(directory, "steps"), logs, reports) ??
          command.parts?.[0]?.command ??
          command.script,
        workingDirectory: record.worktreePath,
        directory,
        logs,
        timeoutSeconds: command.timeoutSeconds,
        environment: {
          [REPORT_VARIABLE]: reports[0]!,
          ...(command.failureNote === undefined
            ? null
            : {
                CAKE_MERGE_CHECK_FAILURE: note,
                // Always set, because a check can itself run a Cake that checks something.
                CAKE_MERGE_CHECK_RETRY: command.retry ? "1" : "",
              }),
        },
        save: observer.save,
      })
      .pipe(Effect.result);
    if (started._tag === "Failure") {
      const { message } = started.failure;
      const failure = yield* failed(logs[0], "start", `could not start: ${message}`);
      yield* Effect.ignore(fileSystem.writeFileString(logs[0], `${message}\n`, { flag: "a" }));
      return failure;
    }
    return (
      (yield* follow(started.success, command, observer)) ??
      // It ran a moment ago, so something ended it, and another run could end the same way.
      (yield* failed(yield* lastLogOf(started.success), "crash", "was ended by a signal"))
    );
  });

  const runCommand = Effect.fn("MergeBatches.runCommand")(function* (
    request: WorktreeCommandRequest,
  ): Effect.fn.Return<CommandResult> {
    const result = yield* commands.run(request).pipe(Effect.result);
    if (result._tag === "Failure") {
      const { reason, message, logPath } = result.failure;
      const output = yield* readLogTail(fileSystem, logPath, FAILURE_TAIL_BYTES).pipe(
        Effect.orElseSucceed(() => ({ text: "", truncated: false })),
      );
      const { failedTests, error } = checkFailureIn(output.text, output.truncated);
      return {
        passed: false,
        reason,
        output: message,
        ...(failedTests ? { failedTests } : null),
        ...(error ? { error } : null),
      };
    }
    const { text } = yield* readLogTail(fileSystem, result.success, OUTPUT_TAIL_BYTES).pipe(
      Effect.orElseSucceed(() => ({ text: "Output unavailable" })),
    );
    return { passed: true, output: `Passed.\n${text}\nFull log: ${result.success}` };
  });
  const runInBatch = Effect.fn("MergeBatches.runInBatch")(function* (
    batchPath: string,
    commit: string,
    command: Pick<MergeCheckCommand, "script" | "timeoutSeconds">,
  ) {
    const record = yield* find(batchPath);
    yield* checkOut(cwdOf(record), commit);
    return yield* runCommand({
      label: "check",
      script: command.script,
      workingDirectory: record.worktreePath,
      logName: `merge-check-${commit.slice(0, 12)}-${crypto.randomUUID().slice(0, 8)}`,
      timeout: `${command.timeoutSeconds} seconds`,
    });
  });
  const runAfterMerge = Effect.fn("MergeBatches.runAfterMerge")(function* ({
    projectPath,
    targetBranch,
    script,
    timeoutSeconds,
  }: Parameters<ManagedWorktreesService["runAfterMerge"]>[0]) {
    // Work on another branch has not merged, so none of its code may run here.
    const head = yield* headBranch(projectPath);
    if (head !== targetBranch)
      return yield* internalError(
        `${projectPath} is on ${head} and not on ${targetBranch}, so the command was not run.`,
      );
    return yield* runCommand({
      label: "after-merge",
      script,
      workingDirectory: projectPath,
      logName: `after-merge-${path.basename(projectPath)}`,
      timeout: `${timeoutSeconds} seconds`,
    });
  });

  const writeReceipts = Effect.fn("MergeBatches.writeReceipts")(function* (
    batchPath: string,
    { members }: MergePublication,
  ) {
    yield* mutateRecords((records) =>
      records.map((record) => {
        if (record.worktreePath === batchPath) return { ...record, mergeBatch: {} };
        const member = members.find((item) => item.worktreePath === record.worktreePath);
        if (!member) return record;
        return {
          ...closedRecord(record, "landed", {
            source: member.source,
            target: member.landed,
            stats: member.stats,
            automaticReceipt: {
              operationId: member.operationId,
              sessionId: member.sessionId,
              commit: member.source,
              resolutionAuthorized: true,
            },
          }),
          resolveAfterLanding: true,
        };
      }),
    );
    for (const { worktreePath } of members) yield* publishRecord(worktreePath);
  });
  const setPublishing = (batchPath: string, publishing: MergePublication | undefined) =>
    mutateRecords((records) =>
      records.map((record) =>
        record.worktreePath === batchPath
          ? { ...record, mergeBatch: publishing ? { publishing } : {} }
          : record,
      ),
    );

  /**
   * Undoes what an unfinished fast-forward wrote. Git writes the files, then the index, then moves
   * the branch. Only what is exactly the content of `commit` counts as Git's. A file with other
   * content is the user's: it stays, and only its index entry goes back. Something else in the
   * index is what the user staged, and nothing is undone around it.
   *
   * The two-tree read-tree changes only what differs between its trees, and refuses if a file does
   * not match the index. So the first tree is the current commit with nothing but Git's leftovers.
   * It is made in the index of the batch checkout.
   */
  const undoFastForward = Effect.fn("MergeBatches.undoFastForward")(function* (
    root: string,
    batch: string,
    branch: string,
    { from, commit }: MergePublication,
  ) {
    const checkedOut = yield* headBranch(root);
    if (checkedOut !== branch)
      return yield* internalError(
        `${root} is on ${checkedOut}. Switch it back to ${branch}, so that Cake can take back the unfinished merge.`,
      );
    const written = new Map(
      (yield* changesBetween(root, from, commit)).map(({ file, after }) => [file, after]),
    );
    const before = yield* indexEntries(root);
    const own = (yield* stagedFiles(root)).filter(
      (file) => written.has(file) && before.get(file) !== written.get(file),
    );
    if (own.length)
      return yield* internalError(
        `${root} has staged changes in files of the unfinished merge: ${named(own)}. Commit or unstage them, so that Cake can take back the rest.`,
      );
    yield* adoptWrittenFiles(root, from, commit);
    const edited = (yield* changedFiles(root)).flatMap(({ file, unstaged }) =>
      unstaged && written.has(file) ? [file] : [],
    );
    if (edited.length)
      yield* gitMutation(root, "--literal-pathspecs", "reset", "-q", "HEAD", "--", ...edited);
    const index = yield* indexEntries(root);
    const leftovers = (yield* stagedFiles(root)).filter(
      (file) => written.has(file) && index.get(file) === written.get(file),
    );
    if (!leftovers.length) return;
    const head = yield* commitOf(root, "HEAD");
    yield* gitMutation(batch, "read-tree", head);
    for (const file of leftovers) {
      const entry = written.get(file)?.replace(" ", ",");
      yield* gitMutation(
        batch,
        "update-index",
        ...(entry
          ? ["--add", "--replace", "--cacheinfo", `${entry},${file}`]
          : ["--force-remove", "--", file]),
      );
    }
    const tree = (yield* gitMutation(batch, "write-tree")).trim();
    yield* gitOptional(root, ["update-index", "-q", "--refresh"]);
    yield* gitMutation(root, "read-tree", "-m", "-u", tree, head);
  });
  /**
   * Git refuses files it finds without an index entry for them, even the ones it wrote itself. An
   * entry that is not the old one is already Git's, or what the user staged.
   */
  const adoptWrittenFiles = Effect.fn("MergeBatches.adoptWrittenFiles")(function* (
    root: string,
    from: string,
    commit: string,
  ) {
    const index = yield* indexEntries(root);
    const unstaged = new Set(
      (yield* changedFiles(root)).flatMap((item) => (item.unstaged ? [item.file] : [])),
    );
    for (const { file, before, after } of yield* changesBetween(root, from, commit)) {
      if (index.get(file) !== before) continue;
      // An added file that Git ignores is missing from the status.
      if (!unstaged.has(file) && before) continue;
      if (!after) {
        if (!(yield* repository.exists(path.join(root, file))))
          yield* gitMutation(root, "update-index", "--force-remove", "--", file);
      } else if (after.startsWith("100")) {
        const written = yield* gitOptional(root, ["hash-object", "--", file]);
        const [mode, blob] = after.split(" ");
        if (written._tag === "Some" && written.value === blob)
          yield* gitMutation(
            root,
            "update-index",
            "--add",
            "--cacheinfo",
            `${mode},${blob},${file}`,
          );
      }
    }
  });
  /**
   * Returns what Git refused. Only the branch tells whether it moved: a hook can fail after the
   * merge, and a Git setting can make a merge succeed without moving it.
   */
  const fastForward = (root: string, commit: string) =>
    gitMutation(
      root,
      "merge",
      "--ff-only",
      "--no-squash",
      "--no-autostash",
      "--no-overwrite-ignore",
      commit,
    ).pipe(
      Effect.as(undefined),
      Effect.catch((error) => Effect.succeed(messageOf(error))),
    );

  /** Same admission and locks as every other landing in the repository. */
  const admitted = <A, E>(
    record: WorktreeRecord,
    members: MergePublication["members"],
    effect: Effect.Effect<A, E>,
  ) => {
    const operationId = `merge-batch:${record.branch}`;
    return Effect.acquireUseRelease(
      acquireLanding(record, operationId, undefined, false),
      () =>
        Effect.gen(function* () {
          yield* acquireLanding(record, operationId);
          const records = yield* Ref.get(recordsRef);
          const targets = new Set([
            record.projectPath,
            ...records
              .filter((item) => members.some((member) => member.worktreePath === item.worktreePath))
              .map((item) => item.projectPath),
          ]);
          return yield* [...targets]
            .sort()
            .reduceRight(
              (inner, target) => repository.withWorktreeLock(target, inner),
              repository.withRepositoryLock(record.projectPath, effect),
            );
        }),
      () => cancelLandingInternal(record, operationId, false).pipe(Effect.asVoid),
    );
  };

  const publish = Effect.fn("MergeBatches.publish")(function* (
    batchPath: string,
    { members, ...change }: MergePublication,
    authorization: MergeAuthorization,
  ) {
    const { from, commit } = change;
    const record = yield* find(batchPath);
    return yield* admitted(
      record,
      members,
      Effect.gen(function* () {
        const target = yield* targetOf(record);
        if (target.commit !== from) return { outcome: "changed" as const };
        const publication = {
          ...change,
          members: yield* Effect.forEach(members, (member) =>
            find(member.worktreePath).pipe(
              Effect.flatMap((source) => outstandingStats(source, member.source)),
              Effect.provideService(Git, repository.gitService),
              Effect.map((stats) => (stats ? { ...member, stats } : member)),
            ),
          ),
        };
        const { startedBy } = change;
        const wanted =
          startedBy && startedBy.by !== "manager" && startedBy.mergeNow
            ? "The user chose to merge this now"
            : "The work passed its check";
        if (commit !== from) {
          const head = yield* headBranch(target.path);
          if (head !== target.branch)
            return {
              outcome: "blocked" as const,
              obstacle: "target-branch" as const,
              summary: `Waiting for ${target.branch}`,
              detail: `${wanted}, but Cake cannot merge it into ${target.branch}, because ${target.path} is on ${head}.`,
              fix: `Switch ${target.path} back to ${target.branch}.`,
            };
          const local = new Set((yield* changedFiles(target.path)).map((item) => item.file));
          const files: string[] = [];
          for (const { file, before } of yield* changesBetween(target.path, from, commit))
            // Git does not list a file that it ignores, but merging would write over it.
            if (
              local.has(file) ||
              (!before && (yield* repository.exists(path.join(target.path, file))))
            )
              files.push(file);
          if (files.length)
            return {
              outcome: "blocked" as const,
              obstacle: "local-changes" as const,
              summary: `Waiting for ${files[0]}${files.length > 1 ? ` and ${files.length - 1} more` : ""}`,
              detail: `${wanted}, but it changes files that are not committed in ${target.path}: ${named(files)}. Merging would write over them.`,
              fix: `Commit ${files.length > 1 ? "these files" : "this file"} or move ${files.length > 1 ? "them" : "it"} away.`,
            };
        }
        const transition = Effect.gen(function* () {
          if (commit !== from) yield* setPublishing(batchPath, publication);
          // Sessions, settings and the target can change while Cake reads and saves. The target
          // comes last, because Git moves whatever branch is checked out by then.
          const unchanged =
            (yield* authorization.stands) &&
            (commit === from
              ? (yield* targetOf(record)).commit === from
              : yield* isReadyAt(target.path, target.branch, from));
          if (!unchanged) {
            if (commit !== from) yield* setPublishing(batchPath, undefined);
            return { outcome: "changed" as const };
          }
          const refused = commit === from ? undefined : yield* fastForward(target.path, commit);
          const reached = (yield* targetOf(record)).commit;
          if (reached === commit) {
            yield* writeReceipts(batchPath, publication);
            return { outcome: "landed" as const };
          }
          if (yield* contains(target.path, reached, commit))
            return { outcome: "unconfirmed" as const };
          yield* undoFastForward(target.path, cwdOf(record), target.branch, publication);
          yield* setPublishing(batchPath, undefined);
          return {
            outcome: "blocked" as const,
            obstacle: "git-refused" as const,
            summary: "Waiting for the main checkout",
            detail: `${wanted}, but Git could not merge it into ${target.path}: ${refused?.trim() ?? `it reported success, but ${target.branch} is not at ${commit.slice(0, 12)}.`}`,
          };
        });
        return yield* authorization.whileSwitchHeld(transition.pipe(Effect.uninterruptible));
      }),
    );
  });

  /** The user may have committed on top since, so here the target only has to contain the merge. */
  const recover = Effect.fn("MergeBatches.recover")(function* (
    batchPath: string,
    authorization: MergeAuthorization,
  ) {
    const record = yield* find(batchPath);
    const publication = record.mergeBatch?.publishing;
    if (!publication) return;
    yield* admitted(
      record,
      publication.members,
      Effect.gen(function* () {
        const { from, commit } = publication;
        const target = yield* targetOf(record);
        if (yield* contains(target.path, target.commit, commit))
          return yield* writeReceipts(batchPath, publication);
        const ready = isReadyAt(target.path, target.branch, from);
        if (yield* ready) {
          yield* adoptWrittenFiles(target.path, from, commit);
          const finish = Effect.gen(function* () {
            // The target again and last, like in a normal merge.
            if (!(yield* authorization.stands) || !(yield* ready)) return false;
            yield* fastForward(target.path, commit);
            const landed = yield* contains(target.path, `refs/heads/${target.branch}`, commit);
            if (landed) yield* writeReceipts(batchPath, publication);
            return landed;
          });
          if (yield* authorization.whileSwitchHeld(finish)) return;
        }
        yield* undoFastForward(target.path, cwdOf(record), target.branch, publication);
        yield* setPublishing(batchPath, undefined);
      }).pipe(Effect.uninterruptible),
    );
  });

  return {
    batchTarget: (worktreePath: string) => find(worktreePath).pipe(Effect.flatMap(targetOf)),
    replayInBatch: replay,
    repairBatch,
    recordCombinedCommit,
    batchChanges,
    checkOutBatch: (batchPath: string, commit: string, parts: ReadonlyArray<CheckPart>) =>
      find(batchPath).pipe(Effect.flatMap((record) => checkOutFor(cwdOf(record), commit, parts))),
    checkBatch: check,
    resumeCheck: follow,
    stopCheck: processes.stop,
    keepCheckLogs: processes.keepLogs,
    runInBatch,
    runAfterMerge,
    publishBatch: publish,
    recoverBatch: recover,
    forget: (batchPath: string) =>
      mutateRecords((records) => records.filter((item) => item.worktreePath !== batchPath)),
  };
});
