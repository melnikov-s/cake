import { createHash } from "node:crypto";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";

export type Files = ReadonlyMap<string, string>;
/** New contents by file name. `undefined` deletes the file. */
export type Changes = Readonly<Record<string, string | undefined>>;

interface Commit {
  readonly id: string;
  readonly message: string;
  readonly parents: ReadonlyArray<string>;
  readonly files: Files;
}
interface Checkout {
  /** Undefined while the checkout is on a commit and on no branch. */
  branch: string | undefined;
  head: string;
  files: Map<string, string>;
  /** A rebase that stopped at a conflict. `head` is what it replayed so far. */
  rebase?: {
    readonly branch: string | undefined;
    readonly source: string;
    /** The commit in conflict, and the ones after it. */
    readonly rest: ReadonlyArray<Commit>;
    readonly conflicts: ReadonlyArray<string>;
  };
}
export type Replay =
  | { readonly tip: string }
  | {
      readonly tip?: undefined;
      readonly conflicts: ReadonlyArray<string>;
      readonly onto: string;
      readonly rest: ReadonlyArray<Commit>;
    }
  /** Only a merge commit has some of the changes. */
  | { readonly tip?: undefined; readonly conflicts?: undefined; readonly rest?: undefined };

const sameFiles = (a: Files, b: Files) => changedBetween(a, b).length === 0;
const changedBetween = (a: Files, b: Files) =>
  [...new Set([...a.keys(), ...b.keys()])].filter((name) => a.get(name) !== b.get(name)).sort();

/**
 * A repository with its checkouts as plain data, for tests of what Cake decides about branches. Two
 * changes of one file conflict, also in different lines. It has no index, no ignored files and no
 * locks: tests about those need real Git.
 */
export function makeMemoryRepository(root: string, base: Changes) {
  const commits = new Map<string, Commit>();
  const branches = new Map<string, string>();
  const checkouts = new Map<string, Checkout>();

  const commitOf = (id: string) => {
    const commit = commits.get(id);
    if (!commit) throw new Error(`There is no commit ${id}`);
    return commit;
  };
  const checkoutAt = (path: string) => {
    const checkout = checkouts.get(path);
    if (!checkout) throw new Error(`There is no checkout at ${path}`);
    return checkout;
  };
  const branchTip = (branch: string) => {
    const tip = branches.get(branch);
    if (tip === undefined) throw new Error(`There is no branch ${branch}`);
    return tip;
  };
  const addCommit = (message: string, parents: ReadonlyArray<string>, files: Files) => {
    const id = createHash("sha1")
      .update(`${commits.size}\0${message}\0${parents.join()}`)
      .digest("hex");
    commits.set(id, { id, message, parents, files: new Map(files) });
    return id;
  };
  const moveTo = (checkout: Checkout, id: string) => {
    checkout.head = id;
    if (checkout.branch !== undefined) branches.set(checkout.branch, id);
  };
  const applyTo = (files: Map<string, string>, changes: Changes) => {
    for (const [name, content] of Object.entries(changes))
      if (content === undefined) files.delete(name);
      else files.set(name, content);
    return files;
  };

  /** The commit and everything before it. Later commits come first. */
  const history = (id: string) => {
    const seen = new Set<string>();
    const ordered: Commit[] = [];
    const visit = (next: string) => {
      if (seen.has(next)) return;
      seen.add(next);
      const commit = commitOf(next);
      commit.parents.forEach(visit);
      ordered.push(commit);
    };
    visit(id);
    return ordered.reverse();
  };
  const contains = (id: string, ancestor: string) =>
    history(id).some((commit) => commit.id === ancestor);
  /** What `source` has and none of the others, oldest first. */
  const missingFrom = (source: string, ...others: ReadonlyArray<string>) => {
    const known = new Set(others.flatMap((id) => history(id).map((commit) => commit.id)));
    return history(source)
      .filter((commit) => !known.has(commit.id))
      .reverse();
  };
  const mergeBase = (a: string, b: string) => {
    const inA = new Set(history(a).map((commit) => commit.id));
    const common = history(b).find((commit) => inA.has(commit.id));
    if (!common) throw new Error("The commits have no history in common");
    return common;
  };
  const combine = (before: Files, ours: Files, theirs: Files) => {
    const files = new Map(ours);
    const conflicts: string[] = [];
    for (const name of changedBetween(before, theirs)) {
      const change = theirs.get(name);
      if (ours.get(name) === change) continue;
      if (ours.get(name) !== before.get(name)) conflicts.push(name);
      else applyTo(files, { [name]: change });
    }
    return { files, conflicts };
  };
  const merged = (onto: string, source: string) =>
    combine(mergeBase(onto, source).files, commitOf(onto).files, commitOf(source).files);

  const replayAll = (list: ReadonlyArray<Commit>, onto: string): Replay => {
    let tip = onto;
    for (const [index, commit] of list.entries()) {
      const parent = commit.parents[0];
      if (parent === tip) {
        tip = commit.id;
        continue;
      }
      const before = parent === undefined ? new Map<string, string>() : commitOf(parent).files;
      const current = commitOf(tip).files;
      const { files, conflicts } = combine(before, current, commit.files);
      if (conflicts.length) return { conflicts, onto: tip, rest: list.slice(index) };
      // Git keeps a commit that was empty, and drops one that became empty.
      if (sameFiles(files, current) && !sameFiles(before, commit.files)) continue;
      tip = addCommit(commit.message, [tip], files);
    }
    return { tip };
  };
  /** Puts the new commits of `source` on `onto`, one by one and without its merge commits. */
  const replay = (source: string, onto: string, base = onto): Replay => {
    const list = missingFrom(source, base, onto);
    const result = replayAll(
      list.filter((commit) => commit.parents.length < 2),
      onto,
    );
    if (result.tip === undefined) return result;
    const drops = result.tip === onto || list.some((commit) => commit.parents.length > 1);
    if (!drops) return result;
    const expected = merged(onto, source);
    return !expected.conflicts.length && sameFiles(expected.files, commitOf(result.tip).files)
      ? result
      : {};
  };

  const status = (path: string) => {
    const { files, head } = checkoutAt(path);
    return changedBetween(commitOf(head).files, files);
  };
  /** Puts a checkout on a commit and keeps the files that nobody committed. */
  const advance = (path: string, id: string) => {
    const checkout = checkoutAt(path);
    const own = status(path).map((name) => [name, checkout.files.get(name)] as const);
    checkout.files = applyTo(new Map(commitOf(id).files), Object.fromEntries(own));
    moveTo(checkout, id);
  };
  const write = (path: string, changes: Changes): void => {
    applyTo(checkoutAt(path).files, changes);
  };
  /** Commits every file of the checkout, with these changes. */
  const commit = (message: string, changes: Changes = {}, path = root) => {
    const checkout = checkoutAt(path);
    applyTo(checkout.files, changes);
    const id = addCommit(message, [checkout.head], checkout.files);
    moveTo(checkout, id);
    return id;
  };

  /** Leaves a checkout as Git does at a conflict: marks in those files, and the rest applied. */
  const stopAt = (checkout: Checkout, source: string, result: Replay) => {
    const conflicting = result.tip === undefined ? result.rest?.[0] : undefined;
    if (result.tip !== undefined || !result.conflicts || !conflicting) return;
    const { conflicts, onto, rest } = result;
    const ours = commitOf(onto).files;
    const before = commitOf(conflicting.parents[0] ?? "").files;
    const mark = (name: string) =>
      `<<<<<<<\n${ours.get(name) ?? ""}=======\n${conflicting.files.get(name) ?? ""}>>>>>>>\n`;
    checkout.rebase = {
      branch: checkout.rebase ? checkout.rebase.branch : checkout.branch,
      source,
      rest,
      conflicts,
    };
    checkout.branch = undefined;
    checkout.head = onto;
    checkout.files = applyTo(
      combine(before, ours, conflicting.files).files,
      Object.fromEntries(conflicts.map((name) => [name, mark(name)])),
    );
  };
  const finishRebase = (checkout: Checkout, tip: string) => {
    if (checkout.rebase) checkout.branch = checkout.rebase.branch;
    delete checkout.rebase;
    checkout.files = new Map(commitOf(tip).files);
    moveTo(checkout, tip);
  };
  const rebasing = (path: string) => {
    const checkout = checkoutAt(path);
    if (!checkout.rebase) throw new Error(`No rebase is in progress in ${path}`);
    return { checkout, rebase: checkout.rebase };
  };

  checkouts.set(root, { branch: "main", head: "", files: new Map() });
  const first = addCommit("Base", [], applyTo(new Map(), base));
  branches.set("main", first);
  checkouts.set(root, { branch: "main", head: first, files: new Map(commitOf(first).files) });

  return {
    root,
    /** What Cake saved about its worktrees. */
    records: [] as ReadonlyArray<WorktreeRecord>,
    exists: (path: string) => checkouts.has(path),
    checkouts: () => [...checkouts.keys()],
    /** The root of the checkout that a folder is in. */
    checkoutOf: (path: string) =>
      [...checkouts.keys()].find((item) => path === item || path.startsWith(`${item}/`)),
    addCheckout: (path: string, branch: string) => {
      const head = branchTip(branch);
      checkouts.set(path, { branch, head, files: new Map(commitOf(head).files) });
    },
    removeCheckout: (path: string) => void checkouts.delete(path),
    branchOf: (path: string) => checkoutAt(path).branch,
    /** Goes to another branch, which starts here if it is new. */
    switchTo: (branch: string, path = root) => {
      const checkout = checkoutAt(path);
      if (!branches.has(branch)) branches.set(branch, checkout.head);
      checkout.branch = undefined;
      advance(path, branchTip(branch));
      checkout.branch = branch;
    },
    hasBranch: (branch: string) => branches.has(branch),
    addBranch: (branch: string, at: string) => void branches.set(branch, at),
    deleteBranch: (branch: string) => void branches.delete(branch),
    branchTip,

    head: (path = root) => checkoutAt(path).head,
    parentOf: (id: string) => commitOf(id).parents[0] ?? "",
    messageOf: (id: string) => commitOf(id).message,
    filesOf: (id: string) => commitOf(id).files,
    changedFiles: (from: string, to: string) =>
      changedBetween(commitOf(from).files, commitOf(to).files),
    contains,
    missingFrom,
    mergeBase: (a: string, b: string) => mergeBase(a, b).id,
    /** The subject of each commit, newest first. */
    subjects: (branch = "main") =>
      history(branchTip(branch)).map((item) => item.message.split("\n")[0] ?? ""),
    /** The same for every branch together. */
    allSubjects: () =>
      [...branches.values()].flatMap((tip) => history(tip)).map((item) => item.message),

    read: (name: string, path = root) => checkoutAt(path).files.get(name),
    write,
    status,
    advance,
    commit,
    /** Puts another version of the last commit in its place. */
    amend: (message: string, changes: Changes, path: string) => {
      const checkout = checkoutAt(path);
      const { parents } = commitOf(checkout.head);
      applyTo(checkout.files, changes);
      moveTo(checkout, addCommit(message, parents, checkout.files));
    },
    addCommit: (message: string, parent: string, changes: Changes) =>
      addCommit(message, [parent], applyTo(new Map(commitOf(parent).files), changes)),
    /** Takes the last commit back with a new one. */
    revert: (path = root) => {
      const { message, parents } = commitOf(checkoutAt(path).head);
      const before = commitOf(parents[0] ?? "").files;
      const id = addCommit(`Revert "${message}"`, [checkoutAt(path).head], before);
      advance(path, id);
    },
    /** Moves a checkout and its branch to a commit, and drops what is not committed. */
    reset: (id: string, path = root) => {
      const checkout = checkoutAt(path);
      checkout.files = new Map(commitOf(id).files);
      moveTo(checkout, id);
    },
    /** Puts a checkout on a commit and on no branch, without anything else in it. */
    detach: (id: string, path: string) => {
      const checkout = checkoutAt(path);
      delete checkout.rebase;
      checkout.branch = undefined;
      checkout.files = new Map(commitOf(id).files);
      checkout.head = id;
    },
    /** Every file of a checkout, also those that nobody committed. */
    filesIn: (path: string): Files => checkoutAt(path).files,
    /** Merges a branch into a checkout. `changes` are then only in the merge commit. */
    merge: (branch: string, path: string, changes: Changes = {}) => {
      const checkout = checkoutAt(path);
      const other = branchTip(branch);
      const { files, conflicts } = merged(checkout.head, other);
      if (conflicts.length) throw new Error(`Conflict in ${conflicts.join(", ")}`);
      checkout.files = applyTo(files, changes);
      moveTo(
        checkout,
        addCommit(`Merge branch '${branch}'`, [checkout.head, other], checkout.files),
      );
    },

    replay,
    /** Puts the changes between two commits on another one, as one commit. */
    transplant: (from: string, to: string, onto: string, message: string) => {
      const { files, conflicts } = combine(
        commitOf(from).files,
        commitOf(onto).files,
        commitOf(to).files,
      );
      return conflicts.length ? { conflicts } : { tip: addCommit(message, [onto], files) };
    },
    /** Replays the branch of a checkout. A conflict leaves the rebase in progress there. */
    rebase: (path: string, onto: string, base = onto) => {
      const checkout = checkoutAt(path);
      const source = checkout.head;
      const result = replay(source, onto, base);
      if (result.tip !== undefined) finishRebase(checkout, result.tip);
      else stopAt(checkout, source, result);
      return result;
    },
    rebaseIn: (path: string) => checkoutAt(path).rebase,
    /** `git rebase --continue` after the conflicts were resolved in these files. */
    continueRebase: (path: string, resolved: Changes) => {
      const { checkout, rebase } = rebasing(path);
      const [conflicting, ...rest] = rebase.rest;
      applyTo(checkout.files, resolved);
      const tip = addCommit(conflicting?.message ?? "", [checkout.head], checkout.files);
      const result = replayAll(rest, tip);
      if (result.tip !== undefined) finishRebase(checkout, result.tip);
      else stopAt(checkout, rebase.source, result);
    },
    abortRebase: (path: string) => {
      const { checkout, rebase } = rebasing(path);
      finishRebase(checkout, rebase.source);
    },
  };
}
export type MemoryRepository = ReturnType<typeof makeMemoryRepository>;
